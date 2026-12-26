"""Web Push (RFC 8030, 8291, 8292): the VAPID key, the allow-list of push services, sending one
message, and the phones (`push_subscriptions`) of a login. Attendance alerts use it; anything
that notifies later does too.

Payload encryption is `http-ece` (web-push-libs); the VAPID token is PyJWT; the request is ours,
so redirects are never followed and only allow-listed hosts are ever called. Endpoints and keys
are secrets: never logged, never returned.
"""

import asyncio
import base64
import hashlib
import logging
import os
import re
import time
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Literal
from uuid import UUID

import http_ece
import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger("app.push")
# Their INFO/DEBUG lines carry the request URL (the phone's secret address) and headers.
for _name in ("httpx", "httpcore"):
    logging.getLogger(_name).setLevel(logging.WARNING)

# Chrome/Android/Edge-on-Android (FCM), Firefox, Safari/iOS, Edge on Windows. In code on
# purpose: an address from a browser must never make the server call anything else.
PUSH_HOSTS = frozenset({"fcm.googleapis.com"})
PUSH_SUFFIXES = (".push.services.mozilla.com", ".push.apple.com", ".notify.windows.com")
MAX_ENDPOINT = 1000
MAX_PHONES = 5  # per login; the oldest is dropped
SEND_TIMEOUT = 10.0  # seconds, the whole request

Sent = Literal["ok", "gone", "retry", "rejected"]


class PushSettings(BaseSettings):
    model_config = SettingsConfigDict(extra="ignore", hide_input_in_errors=True)

    # The API has the public key only; the worker alone has the private key and the subject.
    # scripts/vapid_keys.py makes all three.
    vapid_public_key: str = ""
    # 32-byte P-256 private key, base64url
    vapid_private_key: SecretStr = SecretStr("")
    # A contact for the push services: "mailto:..." or "https://..."
    vapid_subject: str = ""


@dataclass(frozen=True)
class Vapid:
    private_key: ec.EllipticCurvePrivateKey
    public_key: str  # base64url, what the browser subscribes with
    subject: str


@dataclass(frozen=True)
class Phone:
    id: UUID
    endpoint: str = field(repr=False)  # secrets: never in a traceback or a log line
    p256dh: str = field(repr=False)
    auth: str = field(repr=False)


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def unb64(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _point(key: ec.EllipticCurvePublicKey) -> bytes:
    return key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)


@lru_cache
def public_key() -> str | None:
    """What the API hands to browsers. None when alerts are not set up (missing or unusable)."""
    raw = PushSettings().vapid_public_key.strip()
    if not raw:
        return None
    try:
        point = unb64(raw)
        if len(point) != 65 or point[0] != 4:
            raise ValueError
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
    except ValueError:
        logger.error("VAPID_PUBLIC_KEY is not usable: push is off")
        return None
    return b64(point)


@lru_cache
def vapid() -> Vapid | None:
    """The worker's signing key. None when sending is not set up: nothing is sent, and nothing
    else is affected."""
    settings = PushSettings()
    raw = settings.vapid_private_key.get_secret_value().strip()
    subject = settings.vapid_subject.strip()
    if not raw and not subject:
        return None
    try:
        secret = unb64(raw)
        if len(secret) != 32 or not subject.startswith(("mailto:", "https://")):
            raise ValueError
        key = ec.derive_private_key(int.from_bytes(secret), ec.SECP256R1())
    except ValueError:  # the message could quote the key: never log it
        logger.error("VAPID_PRIVATE_KEY or VAPID_SUBJECT is not usable: push is off")
        return None
    public = b64(_point(key.public_key()))
    # phones subscribed with another public key would refuse everything signed with this one
    if settings.vapid_public_key.strip() and public_key() != public:
        logger.error("VAPID_PUBLIC_KEY does not belong to VAPID_PRIVATE_KEY: push is off")
        return None
    return Vapid(key, public, subject)


def allowed_endpoint(url: str) -> bool:
    """https to a known push service, checked with the parser that will send."""
    if not url.startswith("https://") or len(url) > MAX_ENDPOINT or not url.isascii():
        return False
    if any(c <= " " or c in "\\#\x7f" for c in url):
        return False
    try:
        parsed = httpx.URL(url)
        host, port, userinfo = parsed.host, parsed.port, parsed.userinfo
    except (httpx.InvalidURL, ValueError):
        return False
    # plain names only: no percent-encoded bytes (a resolver may cut a name at %00)
    if userinfo or port not in (None, 443) or not re.fullmatch(r"[a-z0-9.-]+", host):
        return False
    return host in PUSH_HOSTS or host.endswith(PUSH_SUFFIXES)


def valid_keys(p256dh: str, auth: str) -> bool:
    if len(p256dh) > 100 or len(auth) > 40 or not (p256dh + auth).isascii():
        return False
    try:
        point = unb64(p256dh)
        if len(point) != 65 or point[0] != 4 or len(unb64(auth)) != 16:
            return False
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
    except ValueError:
        return False
    return True


def push_client(transport: httpx.AsyncBaseTransport | None = None) -> httpx.AsyncClient:
    """`transport` is for tests only (a fake push service)."""
    return httpx.AsyncClient(
        transport=transport, timeout=SEND_TIMEOUT, follow_redirects=False, trust_env=False
    )


def _request(vapid_key: Vapid, phone: Phone, payload: bytes) -> tuple[bytes, str]:
    sender = ec.generate_private_key(ec.SECP256R1())  # one per message
    body = http_ece.encrypt(
        payload,
        salt=os.urandom(16),
        private_key=sender,
        dh=unb64(phone.p256dh),
        auth_secret=unb64(phone.auth),
        version="aes128gcm",
    )
    url = httpx.URL(phone.endpoint)
    token = jwt.encode(
        {
            "aud": f"https://{url.host}",
            "exp": int(time.time()) + 12 * 3600,
            "sub": vapid_key.subject,
        },
        vapid_key.private_key,
        algorithm="ES256",
    )
    return body, f"vapid t={token}, k={vapid_key.public_key}"


async def send(
    client: httpx.AsyncClient,
    vapid_key: Vapid,
    phone: Phone,
    payload: bytes,
    *,
    ttl: int,
    topic: str,
) -> Sent:
    """Never raises for a push failure, and never logs the address. `topic` makes the push
    service replace an undelivered message of the same topic."""
    if not allowed_endpoint(phone.endpoint) or not valid_keys(phone.p256dh, phone.auth):
        return "gone"  # never called; the row is removed
    try:
        body, authorization = _request(vapid_key, phone, payload)
        async with asyncio.timeout(SEND_TIMEOUT):
            request = client.build_request(
                "POST",
                phone.endpoint,
                content=body,
                headers={
                    "Authorization": authorization,
                    "Content-Encoding": "aes128gcm",
                    "Content-Type": "application/octet-stream",
                    "TTL": str(ttl),
                    "Urgency": "high",
                    "Topic": topic,
                },
            )
            response = await client.send(request, stream=True)  # the answer's body is not read
            await response.aclose()
    except (httpx.HTTPError, TimeoutError, OSError):
        return "retry"
    status = response.status_code
    if 200 <= status < 300:
        return "ok"
    if status in (404, 410):
        return "gone"
    if status in (408, 425, 429) or status >= 500:
        return "retry"
    return "rejected"  # includes redirects: they are not followed


def topic_for(value: str) -> str:
    """At most 32 characters of the base64url alphabet (RFC 8030 section 5.4)."""
    return b64(hashlib.sha256(value.encode()).digest())[:32]


# ---- Phones. All in the caller's tenant transaction (RLS). ----


def _hash(endpoint: str) -> str:
    # surrogatepass: a malformed address from a browser simply matches no phone
    return hashlib.sha256(endpoint.encode(errors="surrogatepass")).hexdigest()


async def add_phone(
    s: AsyncSession, user_id: UUID, version: int, endpoint: str, p256dh: str, auth: str
) -> int:
    """The phone now belongs to this login (and to no other), for this token version. Returns
    how many phones the login has."""
    await s.execute(text("SELECT 1 FROM users WHERE id = :u FOR NO KEY UPDATE"), {"u": user_id})
    await s.execute(
        text(
            "INSERT INTO push_subscriptions"
            " (user_id, token_version, endpoint, endpoint_hash, p256dh, auth)"
            " VALUES (:u, :v, :e, :h, :p, :a)"
            " ON CONFLICT (tenant_id, endpoint_hash) DO UPDATE SET user_id = excluded.user_id,"
            " token_version = excluded.token_version, p256dh = excluded.p256dh,"
            " auth = excluded.auth"
            # the same phone again: nothing is written
            " WHERE (push_subscriptions.user_id, push_subscriptions.token_version,"
            "   push_subscriptions.p256dh, push_subscriptions.auth)"
            "   IS DISTINCT FROM (excluded.user_id, excluded.token_version, excluded.p256dh,"
            "   excluded.auth)"
        ),
        {
            "u": user_id,
            "v": version,
            "e": endpoint,
            "h": _hash(endpoint),
            "p": p256dh,
            "a": auth,
        },
    )
    await s.execute(
        text(
            "DELETE FROM push_subscriptions WHERE user_id = :u AND (token_version <> :v OR id IN"
            " (SELECT id FROM push_subscriptions WHERE user_id = :u"
            "  ORDER BY updated_at DESC, id DESC OFFSET :max))"
        ),
        {"u": user_id, "v": version, "max": MAX_PHONES},
    )
    return await count_phones(s, user_id, version)


async def count_phones(s: AsyncSession, user_id: UUID, version: int) -> int:
    n: int = (
        await s.execute(
            text(
                "SELECT count(*) FROM push_subscriptions WHERE user_id = :u AND token_version = :v"
            ),
            {"u": user_id, "v": version},
        )
    ).scalar_one()
    return n


async def drop_phone(
    s: AsyncSession, endpoint: str, *, keep_user: UUID | None = None, only_user: UUID | None = None
) -> None:
    """Stop alerts to one phone. Knowing its endpoint means holding the phone."""
    await s.execute(
        text(
            "DELETE FROM push_subscriptions WHERE endpoint_hash = :h"
            " AND (CAST(:keep AS uuid) IS NULL OR user_id <> :keep)"
            " AND (CAST(:only AS uuid) IS NULL OR user_id = :only)"
        ),
        {"h": _hash(endpoint), "keep": keep_user, "only": only_user},
    )


async def drop_user_phones(s: AsyncSession, user_id: UUID) -> None:
    await s.execute(text("DELETE FROM push_subscriptions WHERE user_id = :u"), {"u": user_id})
