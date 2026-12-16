import asyncio
import hashlib
import hmac
import time
from typing import Any, Dict, Optional

import httpx
import jwt


def sign_identity_headers(
    *,
    secret: str,
    user_id: str,
    session_id: str = "",
    analytics_anon_id: str = "",
    role: str = "user",
    timestamp: Optional[int] = None,
) -> Dict[str, str]:
    """Produces HMAC-SHA256 trusted internal headers after ForwardAuth validation."""
    ts = str(timestamp or int(time.time()))
    canonical = f"{user_id}|{session_id}|{analytics_anon_id}|{role}|{ts}"
    sig = hmac.new(secret.encode("utf-8"), canonical.encode("utf-8"), hashlib.sha256).hexdigest()
    return {
        "X-User-Id": user_id,
        "X-Session-Id": session_id,
        "X-Analytics-Anon-Id": analytics_anon_id,
        "X-User-Role": role,
        "X-Identity-Ts": ts,
        "X-Identity-Sig": sig,
    }


def verify_identity_headers(
    *,
    secret: str,
    user_id: Optional[str],
    session_id: str,
    analytics_anon_id: str,
    role: str,
    ts_raw: Optional[str],
    signature: Optional[str],
    max_skew_seconds: int = 300,
) -> bool:
    """Verifies gateway/auth HMAC signature and prevents replay outside max_skew_seconds."""
    if not user_id or not ts_raw or not signature:
        return False
    try:
        ts_val = int(ts_raw)
    except ValueError:
        return False
    if abs(int(time.time()) - ts_val) > max_skew_seconds:
        return False
    canonical = f"{user_id}|{session_id}|{analytics_anon_id}|{role}|{ts_raw}"
    expected = hmac.new(secret.encode("utf-8"), canonical.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)


class JWKSClient:
    """Lightweight cached JWKS fetcher for verifying RS256 Bearer JWTs."""

    def __init__(
        self,
        jwks_url: str,
        cache_ttl_seconds: int = 300,
        min_refresh_interval_seconds: int = 10,
        expected_issuer: Optional[str] = None,
        expected_audience: Optional[str] = None,
    ) -> None:
        self.jwks_url = jwks_url
        self.cache_ttl_seconds = cache_ttl_seconds
        self.min_refresh_interval_seconds = min_refresh_interval_seconds
        self.expected_issuer = expected_issuer
        self.expected_audience = expected_audience
        self._keys_by_kid: Dict[str, Any] = {}
        self._public_keys_by_kid: Dict[str, Any] = {}
        self._fetched_at: float = 0.0
        self._lock = asyncio.Lock()

    async def verify_token(self, token: str) -> Dict[str, Any]:
        header = jwt.get_unverified_header(token)
        kid = header.get("kid")
        await self._ensure_keys(force=kid not in self._public_keys_by_kid)
        public_key = self._public_keys_by_kid.get(kid)
        if not public_key:
            raise jwt.InvalidTokenError("Unknown JWT key id")
        decode_kwargs: Dict[str, Any] = {
            "algorithms": ["RS256"],
            "options": {
                "verify_iss": bool(self.expected_issuer),
                "verify_aud": bool(self.expected_audience),
            },
        }
        if self.expected_issuer:
            decode_kwargs["issuer"] = self.expected_issuer
        if self.expected_audience:
            decode_kwargs["audience"] = self.expected_audience
        return jwt.decode(token, public_key, **decode_kwargs)

    async def _ensure_keys(self, force: bool = False) -> None:
        now = time.time()
        if not force and self._public_keys_by_kid and (now - self._fetched_at) < self.cache_ttl_seconds:
            return
        if force and self._fetched_at > 0 and (now - self._fetched_at) < self.min_refresh_interval_seconds:
            return

        async with self._lock:
            now = time.time()
            if not force and self._public_keys_by_kid and (now - self._fetched_at) < self.cache_ttl_seconds:
                return
            if force and self._fetched_at > 0 and (now - self._fetched_at) < self.min_refresh_interval_seconds:
                return

            async with httpx.AsyncClient(timeout=3.0) as client:
                resp = await client.get(self.jwks_url)
                resp.raise_for_status()
                jwks = resp.json()

            keys_by_kid: Dict[str, Any] = {}
            public_keys_by_kid: Dict[str, Any] = {}
            for k in jwks.get("keys", []):
                kid = k.get("kid")
                if not kid:
                    continue
                keys_by_kid[kid] = k
                public_keys_by_kid[kid] = jwt.algorithms.RSAAlgorithm.from_jwk(k)

            self._keys_by_kid = keys_by_kid
            self._public_keys_by_kid = public_keys_by_kid
            self._fetched_at = time.time()
