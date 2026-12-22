"""QA: malformed Host headers fail safe, and branch names are never unique across schools."""

from uuid import UUID

import httpx
import pytest

from app.core.config import get_settings
from tests.conftest import School

pytestmark = pytest.mark.anyio

MALFORMED_HOSTS = [
    "%",  # LIKE wildcard
    "_.localhost",
    "' OR 1=1 --",
    "x.localhost'; DROP TABLE branches;--",
    "[::1]:8000",
    ":",
    ".",
    "a" * 5000,
    "two.localhost other.localhost",
]


@pytest.mark.parametrize("host", MALFORMED_HOSTS, ids=range(len(MALFORMED_HOSTS)))
async def test_malformed_host_is_a_safe_404(
    client: httpx.AsyncClient, two_schools: tuple[School, School], host: str
) -> None:
    for path in ("/api/v1/tenant", "/api/v1/branches"):
        resp = await client.get(path, headers={"Host": host})
        assert resp.status_code == 404, (host, path)
        assert resp.json() == {"detail": "school not found"}


async def test_trailing_dot_and_case_resolve_to_the_same_school(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    resp = await client.get("/api/v1/tenant", headers={"Host": f"{a.host.upper()}."})
    assert resp.status_code == 200
    assert resp.json()["name"] == f"School {a.slug}"


async def test_same_branch_name_in_both_schools(
    client: httpx.AsyncClient,
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(get_settings(), "dev_mode", True)  # dev user, so writes are allowed
    a, b = two_schools
    ids: dict[UUID, list[str]] = {}
    for school in (a, b, a):  # twice in A too: names are not unique even within a school
        resp = await client.post(
            "/api/v1/branches", headers={"Host": school.host}, json={"name": "Main Campus"}
        )
        assert resp.status_code == 201
        assert resp.json()["tenant_id"] == str(school.id)
        ids.setdefault(school.id, []).append(resp.json()["id"])
    for school, expected in ((a, 2), (b, 1)):
        rows = (await client.get("/api/v1/branches", headers={"Host": school.host})).json()
        same = [r for r in rows if r["name"] == "Main Campus"]
        assert len(same) == expected
        assert {r["id"] for r in same} == set(ids[school.id])
        assert {r["tenant_id"] for r in rows} == {str(school.id)}
