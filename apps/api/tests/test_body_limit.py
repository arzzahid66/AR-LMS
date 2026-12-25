"""S13: no request body over 3 MB reaches either API, signed in or not."""

from collections.abc import AsyncIterator

import httpx
import pytest

from app.core.body import MAX_BODY_BYTES
from app.main import app as school_app
from app.platform_main import app as platform_app

pytestmark = pytest.mark.anyio

LOGINS = [
    (school_app, "/api/v1/auth/login"),
    (platform_app, "/platform/v1/auth/login"),
]


@pytest.mark.parametrize(("app", "path"), LOGINS, ids=["school", "platform"])
async def test_large_bodies_are_refused_before_login(app: object, path: str) -> None:
    transport = httpx.ASGITransport(app=app)  # type: ignore[arg-type]
    headers = {"Content-Type": "application/json", "Host": "nobody.localhost"}
    big = b'{"username": "' + b"x" * (4 * 1024 * 1024) + b'"}'

    async def chunked() -> AsyncIterator[bytes]:
        for at in range(0, len(big), 65536):
            yield big[at : at + 65536]

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        for content in (big, chunked()):
            r = await client.post(path, headers=headers, content=content)
            assert r.status_code == 413 and len(r.content) < 200, (r.status_code, len(r.content))
    assert MAX_BODY_BYTES == 3 * 1024 * 1024
