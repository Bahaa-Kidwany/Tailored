from __future__ import annotations

import asyncio
import logging
import math
import os
from typing import Any, Dict, List, Optional, Tuple

import httpx

logger = logging.getLogger(__name__)


class LlmClient:
    """Async multi-provider LLM & embedding client (Gemini / OpenAI) with graceful fallback."""

    def __init__(
        self,
        *,
        gemini_api_key: Optional[str] = None,
        openai_api_key: Optional[str] = None,
        gemini_model: Optional[str] = None,
        openai_model: Optional[str] = None,
        gemini_full_model: Optional[str] = None,
        openai_full_model: Optional[str] = None,
        gemini_embed_model: Optional[str] = None,
        openai_embed_model: Optional[str] = None,
    ) -> None:
        self.gemini_api_key = (
            gemini_api_key if gemini_api_key is not None else os.getenv("GEMINI_API_KEY", "")
        ).strip()
        self.openai_api_key = (
            openai_api_key if openai_api_key is not None else os.getenv("OPENAI_API_KEY", "")
        ).strip()
        self.gemini_model = (gemini_model or os.getenv("GEMINI_MODEL", "gemini-2.5-flash")).strip()
        self.openai_model = (openai_model or os.getenv("OPENAI_MODEL", "gpt-4o-mini")).strip()
        self.gemini_full_model = (
            gemini_full_model or os.getenv("GEMINI_FULL_MODEL", "gemini-2.5-pro") or self.gemini_model
        ).strip()
        self.openai_full_model = (
            openai_full_model or os.getenv("OPENAI_FULL_MODEL", "gpt-4o") or self.openai_model
        ).strip()
        self.gemini_embed_model = (
            gemini_embed_model or os.getenv("GEMINI_EMBED_MODEL", "text-embedding-004")
        ).strip()
        self.openai_embed_model = (
            openai_embed_model or os.getenv("OPENAI_EMBED_MODEL", "text-embedding-3-small")
        ).strip()

    @property
    def is_configured(self) -> bool:
        return bool(self.gemini_api_key or self.openai_api_key)

    async def _post_with_retries(
        self,
        url: str,
        *,
        timeout: float = 20.0,
        retry_delays: Tuple[float, ...] = (0.5, 1.0, 2.0),
        **kwargs: Any,
    ) -> httpx.Response:
        retryable_statuses = {429, 500, 502, 503, 504}
        async with httpx.AsyncClient(timeout=timeout) as client:
            for attempt in range(len(retry_delays) + 1):
                try:
                    resp = await client.post(url, **kwargs)
                    if resp.status_code not in retryable_statuses or attempt == len(retry_delays):
                        return resp
                    logger.warning("LLM transient status %s on attempt %s", resp.status_code, attempt + 1)
                except (httpx.TimeoutException, httpx.ConnectError) as exc:
                    if attempt == len(retry_delays):
                        raise
                    logger.warning("LLM transient error on attempt %s: %s", attempt + 1, exc)
                await asyncio.sleep(retry_delays[attempt])
        raise RuntimeError("Unreachable retry state")

    async def generate_text_with_usage(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.2,
        max_tokens: int = 1200,
        tier: str = "fast",
        json_mode: bool = False,
    ) -> Tuple[Optional[str], Dict[str, Any]]:
        empty_usage: Dict[str, Any] = {"prompt_tokens": 0, "completion_tokens": 0, "model": ""}
        if not self.is_configured:
            return None, empty_usage

        g_model = self.gemini_full_model if tier == "full" else self.gemini_model
        o_model = self.openai_full_model if tier == "full" else self.openai_model

        if self.gemini_api_key:
            url = (
                f"https://generativelanguage.googleapis.com/v1beta/models/"
                f"{g_model}:generateContent"
            )
            gen_cfg: Dict[str, Any] = {
                "temperature": temperature,
                "maxOutputTokens": max_tokens,
            }
            if json_mode:
                gen_cfg["responseMimeType"] = "application/json"
            payload = {
                "systemInstruction": {"parts": [{"text": system_prompt}]},
                "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                "generationConfig": gen_cfg,
            }
            try:
                resp = await self._post_with_retries(
                    url,
                    timeout=20.0,
                    params={"key": self.gemini_api_key},
                    json=payload,
                )
                if resp.status_code < 400:
                    data = resp.json()
                    candidates = data.get("candidates") or []
                    um = data.get("usageMetadata") or {}
                    usage = {
                        "prompt_tokens": int(um.get("promptTokenCount") or 0),
                        "completion_tokens": int(um.get("candidatesTokenCount") or 0),
                        "model": g_model,
                    }
                    if candidates:
                        parts = (candidates[0].get("content") or {}).get("parts") or []
                        text = "".join(str(p.get("text") or "") for p in parts).strip()
                        if text:
                            return text, usage
                else:
                    logger.warning("Gemini generateContent returned %s", resp.status_code)
            except Exception as exc:
                logger.warning("Gemini generateContent error: %s", exc)

        if self.openai_api_key:
            try:
                oa_body: Dict[str, Any] = {
                    "model": o_model,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                    "temperature": temperature,
                    "max_tokens": max_tokens,
                }
                if json_mode:
                    oa_body["response_format"] = {"type": "json_object"}
                resp = await self._post_with_retries(
                    "https://api.openai.com/v1/chat/completions",
                    timeout=20.0,
                    headers={"Authorization": f"Bearer {self.openai_api_key}"},
                    json=oa_body,
                )
                if resp.status_code < 400:
                    data = resp.json()
                    choices = data.get("choices") or []
                    u = data.get("usage") or {}
                    usage = {
                        "prompt_tokens": int(u.get("prompt_tokens") or 0),
                        "completion_tokens": int(u.get("completion_tokens") or 0),
                        "model": o_model,
                    }
                    if choices:
                        content = ((choices[0].get("message") or {}).get("content") or "").strip()
                        if content:
                            return content, usage
                else:
                    logger.warning("OpenAI chat completions returned %s", resp.status_code)
            except Exception as exc:
                logger.warning("OpenAI chat completions error: %s", exc)

        return None, empty_usage

    async def generate_text(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.2,
        max_tokens: int = 1200,
        tier: str = "fast",
        json_mode: bool = False,
    ) -> Optional[str]:
        text, _usage = await self.generate_text_with_usage(
            system_prompt,
            user_prompt,
            temperature=temperature,
            max_tokens=max_tokens,
            tier=tier,
            json_mode=json_mode,
        )
        return text

    async def embed_text_with_usage(self, text: str, dim: int = 768) -> Tuple[Optional[List[float]], int]:
        if not self.is_configured or not (text or "").strip():
            return None, 0

        raw_vec: Optional[List[float]] = None
        tokens_used = 0
        clipped = text[:6000]

        if self.gemini_api_key:
            url = (
                f"https://generativelanguage.googleapis.com/v1beta/models/"
                f"{self.gemini_embed_model}:embedContent"
            )
            try:
                async with httpx.AsyncClient(timeout=15.0) as client:
                    resp = await client.post(
                        url,
                        params={"key": self.gemini_api_key},
                        json={
                            "content": {"parts": [{"text": clipped}]},
                            "outputDimensionality": dim,
                        },
                    )
                    if resp.status_code < 400:
                        emb = (resp.json().get("embedding") or {}).get("values")
                        if isinstance(emb, list) and emb:
                            raw_vec = [float(x) for x in emb]
                            tokens_used = max(1, len(clipped) // 4)
                    else:
                        logger.warning("Gemini embedContent returned %s", resp.status_code)
            except Exception as exc:
                logger.warning("Gemini embedContent error: %s", exc)

        if raw_vec is None and self.openai_api_key:
            try:
                async with httpx.AsyncClient(timeout=15.0) as client:
                    resp = await client.post(
                        "https://api.openai.com/v1/embeddings",
                        headers={"Authorization": f"Bearer {self.openai_api_key}"},
                        json={
                            "model": self.openai_embed_model,
                            "input": clipped,
                            "dimensions": dim,
                        },
                    )
                    if resp.status_code < 400:
                        data = resp.json()
                        rows = data.get("data") or []
                        if rows and isinstance(rows[0].get("embedding"), list):
                            raw_vec = [float(x) for x in rows[0]["embedding"]]
                            u = data.get("usage") or {}
                            tokens_used = int(u.get("prompt_tokens") or max(1, len(clipped) // 4))
                    else:
                        logger.warning("OpenAI embeddings returned %s", resp.status_code)
            except Exception as exc:
                logger.warning("OpenAI embeddings error: %s", exc)

        if not raw_vec:
            return None, 0

        if len(raw_vec) < dim:
            raw_vec = raw_vec + [0.0] * (dim - len(raw_vec))
        elif len(raw_vec) > dim:
            raw_vec = raw_vec[:dim]

        norm = math.sqrt(sum(v * v for v in raw_vec)) or 1.0
        return [v / norm for v in raw_vec], tokens_used

    async def embed_text(self, text: str, dim: int = 768) -> Optional[List[float]]:
        vec, _tokens = await self.embed_text_with_usage(text, dim=dim)
        return vec


class LangfuseClient:
    """Lightweight async Langfuse ingestion client with no-op fallback when unconfigured."""

    def __init__(
        self,
        *,
        host: Optional[str] = None,
        public_key: Optional[str] = None,
        secret_key: Optional[str] = None,
    ) -> None:
        self.host = (host if host is not None else os.getenv("LANGFUSE_HOST", "")).strip().rstrip("/")
        self.public_key = (
            public_key if public_key is not None else os.getenv("LANGFUSE_PUBLIC_KEY", "")
        ).strip()
        self.secret_key = (
            secret_key if secret_key is not None else os.getenv("LANGFUSE_SECRET_KEY", "")
        ).strip()

    @property
    def is_configured(self) -> bool:
        return bool(self.host and self.public_key and self.secret_key)

    async def _ingest(self, batch: List[Dict[str, Any]]) -> None:
        if not self.is_configured:
            return
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                resp = await client.post(
                    f"{self.host}/api/public/ingestion",
                    auth=(self.public_key, self.secret_key),
                    json={"batch": batch},
                )
                if resp.status_code >= 400:
                    logger.warning("Langfuse ingestion returned %s", resp.status_code)
        except Exception as exc:
            logger.warning("Langfuse ingestion error: %s", exc)

    async def record_trace(
        self,
        trace_id: str,
        name: str,
        user_id: Optional[str],
        input_data: Dict[str, Any],
        output_data: Dict[str, Any],
        metadata: Optional[Dict[str, Any]] = None,
    ) -> None:
        if not self.is_configured:
            return
        await self._ingest(
            [
                {
                    "id": f"trace_{trace_id}",
                    "type": "trace-create",
                    "body": {
                        "id": trace_id,
                        "name": name,
                        "userId": user_id,
                        "input": input_data,
                        "output": output_data,
                        "metadata": metadata or {},
                    },
                }
            ]
        )

    async def record_score(
        self,
        trace_id: str,
        name: str,
        value: float,
        comment: Optional[str] = None,
    ) -> None:
        if not self.is_configured:
            return
        await self._ingest(
            [
                {
                    "id": f"score_{trace_id}_{name}",
                    "type": "score-create",
                    "body": {
                        "traceId": trace_id,
                        "name": name,
                        "value": value,
                        "comment": comment,
                    },
                }
            ]
        )
