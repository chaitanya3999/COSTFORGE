"""Authentication & security primitives (argon2-cffi, PyJWT, rotating refresh, rate limit)."""

from __future__ import annotations

import hashlib
import secrets
import threading
import time
import uuid
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError

from ..config import get_settings

_hasher = PasswordHasher()


def hash_password(password: str) -> str:
    """Hash a plaintext password using Argon2id via argon2-cffi."""
    return _hasher.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    """Verify a plaintext password against an Argon2id hash."""
    try:
        return _hasher.verify(password_hash, password)
    except (VerifyMismatchError, InvalidHashError):
        return False


def create_access_token(
    *,
    user_id: uuid.UUID,
    company_id: uuid.UUID | None,
    role_code: str,
) -> str:
    """Create a short-lived signed JWT access token (held in memory by client)."""
    settings = get_settings()
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "cid": str(company_id) if company_id is not None else None,
        "role": role_code,
        "type": "access",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=settings.access_token_expire_minutes)).timestamp()),
    }
    return jwt.encode(payload, settings.jwt_secret_key, algorithm=settings.jwt_algorithm)


def decode_access_token(token: str) -> dict[str, str | int | None]:
    """Decode and validate an access JWT."""
    settings = get_settings()
    decoded = jwt.decode(
        token,
        settings.jwt_secret_key,
        algorithms=[settings.jwt_algorithm],
        options={"require": ["sub", "role", "exp", "type"]},
    )
    if decoded.get("type") != "access":
        raise jwt.InvalidTokenError("Invalid token type")
    return decoded  # type: ignore[return-value]


def generate_refresh_token() -> tuple[str, str]:
    """Generate an opaque refresh token and its SHA-256 hash for DB storage."""
    raw = secrets.token_urlsafe(48)
    digest = hash_refresh_token(raw)
    return raw, digest


def hash_refresh_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


class SlidingWindowRateLimiter:
    """Thread-safe in-memory sliding-window limiter (use Redis in multi-worker prod)."""

    def __init__(self, window_seconds: int = 60) -> None:
        self._window = window_seconds
        self._events: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def allow(self, key: str, max_requests: int) -> bool:
        now = time.monotonic()
        cutoff = now - self._window
        with self._lock:
            dq = self._events[key]
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= max_requests:
                return False
            dq.append(now)
            return True

    def reset(self) -> None:
        with self._lock:
            self._events.clear()


login_rate_limiter = SlidingWindowRateLimiter(window_seconds=60)
