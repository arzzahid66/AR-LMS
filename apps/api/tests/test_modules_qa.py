"""QA: a module key that is not in the code registry has no route, even if a DB row turns it on."""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import School
from tests.test_modules_flags import _set_module

pytestmark = pytest.mark.anyio


async def test_unregistered_module_key_is_404(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    await _set_module(owner_engine, a, "transport", True)  # typo / future key, enabled in the DB
    for path in ("/api/v1/transport", "/api/v1/nope", "/api/v1/students/x/y/z"):
        resp = await client.get(path, headers={"Host": a.host})
        assert resp.status_code == 404, path
