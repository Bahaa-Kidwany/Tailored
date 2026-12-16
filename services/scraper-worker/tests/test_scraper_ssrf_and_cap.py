import socket
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

SCRAPER_ROOT = Path(__file__).resolve().parents[1]
if str(SCRAPER_ROOT) not in sys.path:
    sys.path.insert(0, str(SCRAPER_ROOT))

import app.worker as scraper_worker  # noqa: E402
from tailored_kit import ActorContext, EventEnvelope  # noqa: E402


class FakeRedis:
    def __init__(self) -> None:
        self.counts: dict[str, int] = {}
        self.keys: set[str] = set()

    async def incrby(self, key: str, amount: int) -> int:
        self.counts[key] = self.counts.get(key, 0) + amount
        return self.counts[key]

    async def decrby(self, key: str, amount: int) -> int:
        self.counts[key] = self.counts.get(key, 0) - amount
        return self.counts[key]

    async def expire(self, key: str, ttl: int) -> bool:
        return True

    async def set(self, key: str, val: str, nx: bool = False, ex: int = 0) -> bool:
        if nx and key in self.keys:
            return False
        self.keys.add(key)
        return True


@pytest.mark.parametrize(
    "bad_url",
    [
        "file:///etc/passwd",
        "http://127.0.0.1:8001/internal/verify",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.5:5432/",
        "http://192.168.1.10/",
    ],
)
def test_validate_safe_url_blocks_ssrf_targets(bad_url):
    with pytest.raises(ValueError):
        scraper_worker.validate_safe_url(bad_url)


@pytest.mark.asyncio
async def test_fetch_url_blocks_redirect_to_private_ip(monkeypatch):
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 80))]
        if host == "public.example"
        else [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 80))],
    )

    async def fake_get(self, url, **kwargs):
        assert kwargs.get("follow_redirects") is False
        return SimpleNamespace(status_code=302, headers={"location": "http://127.0.0.1/secret"})

    monkeypatch.setattr(httpx.AsyncClient, "get", fake_get)
    res = await scraper_worker._fetch_url_title_desc("https://public.example/job")
    assert res is None


@pytest.mark.asyncio
async def test_apify_failure_yields_no_mock_job_and_rolls_back_cap(monkeypatch):
    redis_client = FakeRedis()
    producer = SimpleNamespace(publish=AsyncMock())
    monkeypatch.setattr(scraper_worker.settings, "apify_api_token", "apify-tok")
    monkeypatch.setattr(scraper_worker.settings, "apify_daily_cap", 2)

    async def fake_post(self, url, **kwargs):
        return SimpleNamespace(status_code=500, json=lambda: [])

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    env = EventEnvelope(
        event_type="scrape.radar.requested",
        producer_service="jobs-service",
        actor=ActorContext(user_id="u1"),
        payload={"query": "Backend", "location": "Cairo", "limit": 2},
    )
    await scraper_worker.process_command(env, redis_client, producer)
    producer.publish.assert_not_awaited()
    # Daily cap rolled back to 0 on failure
    assert all(v == 0 for v in redis_client.counts.values())


@pytest.mark.asyncio
async def test_duplicate_event_id_is_skipped():
    redis_client = FakeRedis()
    producer = SimpleNamespace(publish=AsyncMock())
    env = EventEnvelope(
        event_id="evt-dup-1",
        event_type="scrape.radar.requested",
        producer_service="jobs-service",
        actor=ActorContext(user_id="u1"),
        payload={"query": "Backend"},
    )
    await scraper_worker.process_command(env, redis_client, producer)
    await scraper_worker.process_command(env, redis_client, producer)
    assert "scraper:processed:evt-dup-1" in redis_client.keys
