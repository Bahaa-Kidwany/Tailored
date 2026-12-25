import asyncio
import hashlib
import hmac
import json
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Depends
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine

from tailored_kit.app_factory import create_service_app
from tailored_kit.auth.dependencies import require_internal_service
from tailored_kit.auth.jwks_client import JWKSClient
from tailored_kit.config import ServiceSettings
from tailored_kit.http_client.internal import InternalHttpClient
from tailored_kit.llm import LlmClient
from tailored_kit.messaging_redpanda.consumer import RedpandaConsumer
from tailored_kit.outbox.model import ProcessedEvent, is_event_processed, mark_event_processed


def _generate_rsa_pair(kid: str = "k1"):
    priv = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    priv_pem = priv.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    jwk_dict = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(priv.public_key()))
    jwk_dict["kid"] = kid
    jwk_dict["alg"] = "RS256"
    jwk_dict["use"] = "sig"
    return priv_pem, jwk_dict


def test_production_settings_validation_variants(monkeypatch):
    # Env var comma-separated CORS_ALLOW_ORIGINS must not crash pydantic-settings EnvSettingsSource
    monkeypatch.setenv("CORS_ALLOW_ORIGINS", "http://169.58.140.251,https://tailored.app")
    env_loaded = ServiceSettings(
        environment="production",
        internal_hmac_secret="prod_hmac_secret_123456",
        audit_actor_salt="prod_salt_value_123456",
    )
    assert env_loaded.cors_allow_origins == ["http://169.58.140.251", "https://tailored.app"]
    monkeypatch.delenv("CORS_ALLOW_ORIGINS", raising=False)

    # Dev allows dev_ secrets and wildcard CORS
    dev = ServiceSettings(environment="development", cors_allow_origins="*")
    dev.validate_production_settings()

    # Prod rejects dev_ secrets
    with pytest.raises(ValueError, match="internal_hmac_secret"):
        ServiceSettings(
            environment="production",
            internal_hmac_secret="dev_secret_1234567890",
            audit_actor_salt="prod_salt_value_123456",
            cors_allow_origins="https://app.tailored.site",
        ).validate_production_settings()

    # Prod rejects wildcard CORS
    with pytest.raises(ValueError, match="cors_allow_origins"):
        ServiceSettings(
            environment="production",
            internal_hmac_secret="prod_hmac_secret_123456",
            audit_actor_salt="prod_salt_value_123456",
            cors_allow_origins="*",
        ).validate_production_settings()

    # Prod accepts comma-separated Hostinger origins and strong secrets
    prod = ServiceSettings(
        environment="production",
        internal_hmac_secret="prod_hmac_secret_123456",
        audit_actor_salt="prod_salt_value_123456",
        cors_allow_origins="https://tailored.hostinger.site, https://www.tailored.site",
    )
    prod.validate_production_settings()
    assert prod.cors_allow_origins == ["https://tailored.hostinger.site", "https://www.tailored.site"]


def test_app_factory_cors_and_health_503():
    prod = ServiceSettings(
        service_name="test-svc",
        environment="production",
        internal_hmac_secret="prod_hmac_secret_123456",
        audit_actor_salt="prod_salt_value_123456",
        cors_allow_origins=["https://frontend.hostinger.app"],
    )
    state = {"healthy": True}
    app = create_service_app(
        prod,
        health_check_fn=lambda _app: {"healthy": state["healthy"]},
    )
    assert hasattr(app.state, "jwks_client")
    assert app.state.jwks_client.expected_issuer == "tailored-auth"
    assert app.state.jwks_client.expected_audience == "tailored-api"

    client = TestClient(app)
    r_ok = client.get("/health", headers={"Origin": "https://frontend.hostinger.app"})
    assert r_ok.status_code == 200
    assert r_ok.headers.get("access-control-allow-origin") == "https://frontend.hostinger.app"
    assert r_ok.headers.get("access-control-allow-credentials") == "true"

    r_evil = client.get("/health", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in r_evil.headers

    state["healthy"] = False
    r_deg = client.get("/health")
    assert r_deg.status_code == 503
    assert r_deg.json()["status"] == "degraded"


@pytest.mark.asyncio
async def test_jwks_client_issuer_and_audience_variants():
    priv_pem, jwk_dict = _generate_rsa_pair("k1")
    client = JWKSClient(
        "http://auth-service:8001/.well-known/jwks.json",
        expected_issuer="tailored-auth",
        expected_audience="tailored-api",
    )
    client._public_keys_by_kid = {"k1": jwt.algorithms.RSAAlgorithm.from_jwk(jwk_dict)}
    client._fetched_at = time.time()

    valid_tok = jwt.encode(
        {"sub": "u1", "iss": "tailored-auth", "aud": "tailored-api", "exp": int(time.time()) + 60},
        priv_pem,
        algorithm="RS256",
        headers={"kid": "k1"},
    )
    claims = await client.verify_token(valid_tok)
    assert claims["sub"] == "u1"

    wrong_iss = jwt.encode(
        {"sub": "u1", "iss": "other-auth", "aud": "tailored-api", "exp": int(time.time()) + 60},
        priv_pem,
        algorithm="RS256",
        headers={"kid": "k1"},
    )
    with pytest.raises(jwt.InvalidIssuerError):
        await client.verify_token(wrong_iss)

    wrong_aud = jwt.encode(
        {"sub": "u1", "iss": "tailored-auth", "aud": "wrong-api", "exp": int(time.time()) + 60},
        priv_pem,
        algorithm="RS256",
        headers={"kid": "k1"},
    )
    with pytest.raises(jwt.InvalidAudienceError):
        await client.verify_token(wrong_aud)


def test_internal_hmac_timestamped_and_legacy_variants():
    secret = "prod_hmac_secret_123456"
    dev_settings = ServiceSettings(environment="development", internal_hmac_secret=secret)
    prod_settings = ServiceSettings(
        environment="production",
        internal_hmac_secret=secret,
        audit_actor_salt="prod_salt_value_123456",
        cors_allow_origins=["https://frontend.hostinger.app"],
    )

    def _make_app(s: ServiceSettings):
        a = create_service_app(s)

        @a.get("/internal/ping")
        async def _ping(ctx=Depends(require_internal_service)):
            return {"ok": True, "internal": ctx.is_internal}

        return TestClient(a)

    dev_client = _make_app(dev_settings)
    prod_client = _make_app(prod_settings)

    # New timestamped headers from InternalHttpClient work in both dev & prod
    internal_http = InternalHttpClient(caller_service="jobs-service", hmac_secret=secret)
    ts_headers = internal_http._build_headers()
    assert "X-Internal-Ts" in ts_headers
    assert dev_client.get("/internal/ping", headers=ts_headers).status_code == 200
    assert prod_client.get("/internal/ping", headers=ts_headers).status_code == 200

    # Expired timestamp rejected in both
    old_ts = str(int(time.time()) - 600)
    old_sig = hmac.new(secret.encode(), f"jobs-service:{old_ts}".encode(), hashlib.sha256).hexdigest()
    assert prod_client.get(
        "/internal/ping",
        headers={"X-Internal-Service": "jobs-service", "X-Internal-Ts": old_ts, "X-Internal-Sig": old_sig},
    ).status_code == 401

    # Legacy non-timestamped signature allowed in dev, rejected in prod
    legacy_sig = hmac.new(secret.encode(), b"jobs-service", hashlib.sha256).hexdigest()
    legacy_headers = {"X-Internal-Service": "jobs-service", "X-Internal-Sig": legacy_sig}
    assert dev_client.get("/internal/ping", headers=legacy_headers).status_code == 200
    assert prod_client.get("/internal/ping", headers=legacy_headers).status_code == 401


@pytest.mark.asyncio
async def test_redpanda_consumer_invalid_json_routes_to_dlq_and_tracks_health():
    dlq_producer = SimpleNamespace(is_ready=True, publish=AsyncMock())
    consumer = RedpandaConsumer(
        brokers="redpanda:9092",
        topics=["jobs.events"],
        group_id="jobs-cg",
        handler=AsyncMock(),
        dlq_producer=dlq_producer,
    )
    assert consumer.is_healthy is True

    bad_msg = SimpleNamespace(topic="jobs.events", offset=42, headers=[], value=b"{not-json")
    await consumer._process_message(bad_msg)
    dlq_producer.publish.assert_awaited_once()
    dlq_topic, dlq_env = dlq_producer.publish.call_args.args
    assert dlq_topic == "jobs.events.dlq"
    assert dlq_env.event_type == "consumer.invalid_envelope"


def test_processed_event_idempotency_helpers():
    engine = create_engine("sqlite:///:memory:")
    SQLModel.metadata.create_all(engine, tables=[ProcessedEvent.__table__])
    with Session(engine) as session:
        assert is_event_processed(session, "evt-1") is False
        mark_event_processed(session, "evt-1", "test-group")
        session.commit()
        assert is_event_processed(session, "evt-1") is True
        # Second mark is a safe no-op
        mark_event_processed(session, "evt-1", "test-group")
        session.commit()


@pytest.mark.asyncio
async def test_llm_client_retries_429_and_falls_back_to_openai(monkeypatch):
    calls = []

    class FakeResp:
        def __init__(self, status_code, body):
            self.status_code = status_code
            self._body = body

        def json(self):
            return self._body

    async def fake_post(self, url, **kwargs):
        calls.append(url)
        if "generativelanguage" in url:
            if len([u for u in calls if "generativelanguage" in u]) < 2:
                return FakeResp(429, {})
            return FakeResp(
                200,
                {
                    "candidates": [{"content": {"parts": [{"text": "ok-after-retry"}]}}],
                    "usageMetadata": {"promptTokenCount": 5, "candidatesTokenCount": 3},
                },
            )
        return FakeResp(500, {})

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    monkeypatch.setattr(asyncio, "sleep", AsyncMock())

    llm = LlmClient(gemini_api_key="g-key", openai_api_key="o-key")
    text, usage = await llm.generate_text_with_usage("sys", "usr")
    assert text == "ok-after-retry"
    assert usage["model"] == llm.gemini_model
    assert len(calls) == 2

    # Persistent 503 on Gemini triggers OpenAI fallback
    calls.clear()

    async def fake_post_fallback(self, url, **kwargs):
        calls.append(url)
        if "generativelanguage" in url:
            return FakeResp(503, {})
        return FakeResp(
            200,
            {
                "choices": [{"message": {"content": "openai-fallback"}}],
                "usage": {"prompt_tokens": 4, "completion_tokens": 2},
            },
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post_fallback)
    text2, usage2 = await llm.generate_text_with_usage("sys", "usr")
    assert text2 == "openai-fallback"
    assert usage2["model"] == llm.openai_model
