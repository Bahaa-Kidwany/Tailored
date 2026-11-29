from __future__ import annotations

import json
import os
import sys
import types
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

# Disable OpenTelemetry gRPC span export during offline host unit tests
# before importing app.main or tailored_kit telemetry helpers.
os.environ.setdefault("OTEL_ENABLED", "false")

import pytest
from sqlalchemy import JSON, TypeDecorator, create_engine
from sqlalchemy.pool import StaticPool
from sqlmodel import SQLModel

# Ensure ai-agent-service/app and tailored_kit are importable on host Python / CI
_SERVICE_ROOT = Path(__file__).resolve().parents[1]
_REPO_ROOT = Path(__file__).resolve().parents[3]
_KIT_ROOT = _REPO_ROOT / "packages" / "tailored_kit"

for p in (str(_SERVICE_ROOT), str(_KIT_ROOT)):
    if p not in sys.path:
        sys.path.insert(0, p)

# Provide a lightweight pgvector SQLAlchemy shim when host Python lacks pgvector C/ORM package
try:
    import pgvector.sqlalchemy  # noqa: F401
except ImportError:
    class _ShimVector(TypeDecorator):
        impl = JSON
        cache_ok = True

        def __init__(self, dim: int = 768, *args: Any, **kwargs: Any) -> None:
            self.dim = dim
            super().__init__(*args, **kwargs)

        def process_bind_param(self, value: Any, dialect: Any) -> Any:
            return list(value) if value is not None else None

        def process_result_value(self, value: Any, dialect: Any) -> Any:
            return list(value) if value is not None else None

    pgvec_mod = types.ModuleType("pgvector")
    pgvec_sa_mod = types.ModuleType("pgvector.sqlalchemy")
    pgvec_sa_mod.Vector = _ShimVector  # type: ignore[attr-defined]
    pgvec_mod.sqlalchemy = pgvec_sa_mod  # type: ignore[attr-defined]
    sys.modules["pgvector"] = pgvec_mod
    sys.modules["pgvector.sqlalchemy"] = pgvec_sa_mod


class FakeRedis:
    """In-memory async Redis stand-in implementing commands used by ai-agent-service."""

    def __init__(self) -> None:
        self.kv: Dict[str, Any] = {}
        self.hashes: Dict[str, Dict[str, str]] = {}
        self.ttls: Dict[str, int] = {}

    async def get(self, key: str) -> Optional[str]:
        val = self.kv.get(key)
        return str(val) if val is not None else None

    async def setex(self, key: str, ttl: int, value: Any) -> bool:
        self.kv[key] = str(value)
        self.ttls[key] = ttl
        return True

    async def incrby(self, key: str, amount: int) -> int:
        cur = int(self.kv.get(key, 0) or 0) + int(amount)
        self.kv[key] = str(cur)
        return cur

    async def expire(self, key: str, ttl: int) -> bool:
        self.ttls[key] = ttl
        return True

    async def hincrby(self, key: str, field: str, amount: int) -> int:
        bucket = self.hashes.setdefault(key, {})
        cur = int(bucket.get(field, 0) or 0) + int(amount)
        bucket[field] = str(cur)
        return cur

    async def hgetall(self, key: str) -> Dict[str, str]:
        return dict(self.hashes.get(key, {}))

    async def delete(self, *keys: str) -> int:
        removed = 0
        for k in keys:
            if k in self.kv:
                del self.kv[k]
                removed += 1
            if k in self.hashes:
                del self.hashes[k]
                removed += 1
        return removed


class StubLlmClient:
    """Configurable async LlmClient stub tracking call counts, tiers, and outputs."""

    def __init__(
        self,
        *,
        configured: bool = True,
        reply_json: Optional[Dict[str, Any]] = None,
        raw_reply: Optional[str] = None,
        embedding: Optional[List[float]] = None,
        prompt_tokens: int = 120,
        completion_tokens: int = 45,
        embed_tokens: int = 16,
    ) -> None:
        self.is_configured = configured
        self.reply_json = reply_json
        self.raw_reply = raw_reply
        self.embedding = embedding
        self.prompt_tokens = prompt_tokens
        self.completion_tokens = completion_tokens
        self.embed_tokens = embed_tokens
        self.generate_calls: List[Dict[str, Any]] = []
        self.embed_calls: List[str] = []

    async def generate_text_with_usage(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.2,
        max_tokens: int = 1200,
        tier: str = "fast",
        json_mode: bool = False,
    ) -> Tuple[Optional[str], Dict[str, Any]]:
        self.generate_calls.append(
            {
                "system_prompt": system_prompt,
                "user_prompt": user_prompt,
                "temperature": temperature,
                "max_tokens": max_tokens,
                "tier": tier,
                "json_mode": json_mode,
            }
        )
        if not self.is_configured:
            return None, {"prompt_tokens": 0, "completion_tokens": 0, "model": ""}
        payload = self.raw_reply if self.raw_reply is not None else json.dumps(self.reply_json or {})
        return payload, {
            "prompt_tokens": self.prompt_tokens,
            "completion_tokens": self.completion_tokens,
            "model": f"stub-{tier}",
        }

    async def embed_text_with_usage(self, text: str, dim: int = 768) -> Tuple[Optional[List[float]], int]:
        self.embed_calls.append(text)
        if not self.is_configured:
            return None, 0
        if self.embedding is not None:
            return list(self.embedding), self.embed_tokens
        # Unit vector slightly shifted by text hash length
        v = [0.0] * dim
        idx = abs(hash(text)) % dim
        v[idx] = 1.0
        return v, self.embed_tokens

    async def embed_text(self, text: str, dim: int = 768) -> Optional[List[float]]:
        vec, _tok = await self.embed_text_with_usage(text, dim=dim)
        return vec


@pytest.fixture()
def sqlite_engine():
    from app.main import AI_TABLES  # noqa: WPS433

    eng = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(eng, tables=AI_TABLES)
    return eng


@pytest.fixture()
def fake_redis() -> FakeRedis:
    return FakeRedis()
