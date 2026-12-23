"""Password hashing (argon2id only, RULES R2.4) and the new-password policy.

Passwords are never logged, returned or stored in any reversible form.
"""

from functools import lru_cache

import anyio
import anyio.to_thread
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

MIN_LENGTH = 10
MAX_LENGTH = 128  # bounds argon2 work per request

# Small deny-list of passwords people actually pick (compared case-insensitively).
COMMON_PASSWORDS = frozenset(
    {
        "1234567890",
        "12345678910",
        "0123456789",
        "1122334455",
        "password123",
        "password1234",
        "passw0rd123",
        "qwertyuiop",
        "qwerty12345",
        "asdfghjkl1",
        "iloveyou123",
        "pakistan123",
        "pakistan1947",
        "school1234",
        "school12345",
        "admin12345",
        "welcome123",
        "changeme123",
        "abcdefghij",
        "abc1234567",
    }
)

_hasher = PasswordHasher()  # argon2id with the library's current recommended parameters


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    """Constant-time verify; False on mismatch or an unusable hash."""
    try:
        return _hasher.verify(password_hash, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


# argon2 is CPU/memory heavy: run it off the event loop, at most 4 at a time.
_limiter: anyio.CapacityLimiter | None = None


def _get_limiter() -> anyio.CapacityLimiter:
    global _limiter
    if _limiter is None:
        _limiter = anyio.CapacityLimiter(4)
    return _limiter


async def hash_password_async(password: str) -> str:
    return await anyio.to_thread.run_sync(hash_password, password, limiter=_get_limiter())


async def verify_password_async(password_hash: str, password: str) -> bool:
    return await anyio.to_thread.run_sync(
        verify_password, password_hash, password, limiter=_get_limiter()
    )


def needs_rehash(password_hash: str) -> bool:
    return _hasher.check_needs_rehash(password_hash)


@lru_cache
def _dummy_hash() -> str:
    return _hasher.hash("dummy-password-for-timing")


async def burn_verify_time(password: str) -> None:
    """Spend the same time as a real verify, so unknown users don't answer faster."""
    await verify_password_async(_dummy_hash(), password)


def password_problem(password: str, username: str) -> str | None:
    """Why a new password is not acceptable, or None if it is."""
    if len(password) < MIN_LENGTH:
        return f"password must be at least {MIN_LENGTH} characters"
    if len(password) > MAX_LENGTH:
        return f"password must be at most {MAX_LENGTH} characters"
    lowered = password.lower()
    if lowered in COMMON_PASSWORDS or len(set(password)) < 4:
        return "password is too common"
    if username and username.lower() in lowered:
        return "password must not contain the username"
    return None
