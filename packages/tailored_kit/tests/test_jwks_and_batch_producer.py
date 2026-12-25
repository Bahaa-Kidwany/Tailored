from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, MagicMock

import jwt
import pytest

from tailored_kit.auth.jwks_client import JWKSClient
from tailored_kit.messaging_redpanda.envelope import ActorContext, EventEnvelope
from tailored_kit.messaging_redpanda.producer import RedpandaProducer


def test_jwks_client_cooldown_prevents_unknown_kid_amplification(monkeypatch):
    fetch_count = 0

    class _FakeResp:
        def raise_for_status(self):
            pass

        def json(self):
            return {"keys": [{"kid": "known-kid", "kty": "RSA"}]}

    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def get(self, url):
            nonlocal fetch_count
            fetch_count += 1
            return _FakeResp()

    monkeypatch.setattr("tailored_kit.auth.jwks_client.httpx.AsyncClient", _FakeAsyncClient)
    monkeypatch.setattr("tailored_kit.auth.jwks_client.jwt.algorithms.RSAAlgorithm.from_jwk", lambda k: "rsa-pub-key")
    monkeypatch.setattr("tailored_kit.auth.jwks_client.jwt.get_unverified_header", lambda t: {"kid": "unknown-kid"})

    async def _run():
        client = JWKSClient("http://auth-service:8001/.well-known/jwks.json", min_refresh_interval_seconds=60)
        for _ in range(5):
            with pytest.raises(jwt.InvalidTokenError):
                await client.verify_token("dummy.jwt.token")
        assert fetch_count == 1

    asyncio.run(_run())


def test_redpanda_producer_publish_batch():
    async def _run():
        producer = RedpandaProducer("redpanda:9092")
        fake_aiokafka = MagicMock()

        async def _send(**kwargs):
            fut = asyncio.get_running_loop().create_future()
            fut.set_result(None)
            return fut

        fake_aiokafka.send = AsyncMock(side_effect=_send)
        producer._producer = fake_aiokafka

        items = [
            (
                EventEnvelope(
                    event_type="ui.route.viewed",
                    producer_service="telemetry-audit-service",
                    trace_id="a" * 32,
                    span_id="b" * 16,
                    feature_key="telemetry.route.view",
                    actor=ActorContext(analytics_anon_id="11111111-1111-1111-1111-111111111111"),
                    payload={"route": "/jobs"},
                ),
                "11111111-1111-1111-1111-111111111111",
            )
            for _ in range(4)
        ]

        count = await producer.publish_batch("telemetry.interactions.v1", items)
        assert count == 4
        assert fake_aiokafka.send.await_count == 4

    asyncio.run(_run())
