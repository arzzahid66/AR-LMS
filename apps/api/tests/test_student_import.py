"""M2 student CSV import: check, duplicates, families, the all-or-nothing import, privacy."""

import asyncio
import csv
import io
import logging
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from datetime import date, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import AsyncAdaptedQueuePool

from app.core import body as body_reading
from app.core.config import get_settings
from app.core.identity import cnic_key, phone_key
from app.core.tenancy import TenantDB, set_job_context
from app.core.tokens import create_access_token
from app.main import app
from app.modules.students import imports
from app.modules.students.common import free_number
from app.modules.students.import_check import (
    COLUMNS,
    MAX_BYTES,
    Snapshot,
    check,
    parse_file,
)
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_students_api import _setup, _user

pytestmark = pytest.mark.anyio

S = "/api/v1/students"
IMP = f"{S}/imports"


def csv_bytes(*rows: dict[str, str], bom: bool = True) -> bytes:
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(COLUMNS)
    for row in rows:
        assert set(row) <= set(COLUMNS)
        writer.writerow([row.get(c, "") for c in COLUMNS])
    return out.getvalue().encode("utf-8-sig" if bom else "utf-8")


def kid(first: str, **extra: str) -> dict[str, str]:
    """A valid row; `cls` stands for the class column."""
    row = {"first_name": first, "guardian_name": "Aslam Khan", "relation": "father", **extra}
    if "cls" in row:
        row["class"] = row.pop("cls")
    return row


def _h(school: School, user_id: UUID | None = None) -> dict[str, str]:
    token, _ = create_access_token(user_id or school.user_id, school.id, 0)
    return {"Host": school.host, "Authorization": f"Bearer {token}"}


async def _one(owner: AsyncEngine, school: School, sql: str, **p: Any) -> Any:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        result = await conn.execute(text(sql), p)
        return result.scalar() if result.returns_rows else None


async def _counts(owner: AsyncEngine, school: School) -> tuple[int, ...]:
    tables = ("students", "families", "guardians", "student_guardians", "enrollments")
    return tuple(
        [await _one(owner, school, f"SELECT count(*) FROM {t}") for t in tables]  # noqa: S608
    )


async def _session_id(owner: AsyncEngine, school: School) -> str:
    return str(await _one(owner, school, "SELECT id FROM academic_sessions WHERE is_current"))


async def upload(
    c: httpx.AsyncClient,
    owner: AsyncEngine,
    school: School,
    content: bytes,
    branch: int = 0,
    user: UUID | None = None,
) -> httpx.Response:
    return await c.post(
        IMP,
        params={
            "branch_id": str(school.branch_ids[branch]),
            "session_id": await _session_id(owner, school),
        },
        headers={**_h(school, user), "Content-Type": "text/csv"},
        content=content,
    )


async def checked(
    c: httpx.AsyncClient, owner: AsyncEngine, school: School, *rows: dict[str, str], **kw: Any
) -> dict[str, Any]:
    r = await upload(c, owner, school, csv_bytes(*rows), **kw)
    assert r.status_code == 201, r.text
    report: dict[str, Any] = r.json()
    return report


async def run(
    c: httpx.AsyncClient, school: School, report: dict[str, Any], user: UUID | None = None
) -> httpx.Response:
    return await c.post(
        f"{IMP}/{report['id']}/run", headers=_h(school, user), json={"token": report["token"]}
    )


async def decide(
    c: httpx.AsyncClient, school: School, report: dict[str, Any], *decisions: dict[str, Any]
) -> dict[str, Any]:
    r = await c.put(
        f"{IMP}/{report['id']}/decisions", headers=_h(school), json={"decisions": list(decisions)}
    )
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


def issues(report: dict[str, Any], row_no: int) -> set[tuple[str, str]]:
    row = next(r for r in report["rows"] if r["row_no"] == row_no)
    return {(i["column"], i["code"]) for i in row["issues"]}


def row_of(report: dict[str, Any], row_no: int) -> dict[str, Any]:
    row: dict[str, Any] = next(r for r in report["rows"] if r["row_no"] == row_no)
    return row


# ---------------------------------------------------------------- the file


async def test_file_and_header_errors(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    header = ",".join(COLUMNS)
    good_row = ",Ali" + "," * 13
    bad: list[tuple[bytes, str]] = [
        (b"", "empty"),
        (b"\n\n", "empty"),
        (header.encode(), "no student rows"),
        ((header + "\n,,,,\n").encode(), "no student rows"),
        (b"name,class\nAli,1\n", "wrong column headers"),
        ((header + ",extra\n" + good_row).encode(), "wrong column headers"),
        ((header.replace("phone", "first_name") + "\n" + good_row).encode(), "wrong column"),
        (header.replace(",", ";").encode(), "wrong column headers"),
        ((header + "\n" + good_row).encode("utf-16"), "UTF-8"),
        ((header + "\n,Jos").encode() + b"\xe9" + b"," * 13, "UTF-8"),
        ((header + "\n,A\x00li" + "," * 13).encode(), "not a text CSV"),
        (b"PK\x03\x04rest", "Excel file"),
        ((header + '\n,"Ali" Khan' + "," * 13).encode(), "broken quotes"),
        ((header + '\n,"Ali' + "," * 13).encode(), "broken quotes"),
        ((header + "\n," + "x" * 200_000 + "," * 13).encode(), "too long"),
        (csv_bytes(*[kid(f"K{i}") for i in range(2001)]), "more than 2000"),
    ]
    for content, expected in bad:
        r = await upload(client, owner_engine, a, content)
        assert r.status_code == 422 and expected in r.json()["detail"], (content[:60], r.text)
    big = header.encode() + b"\n" + b"," * MAX_BYTES
    r = await upload(client, owner_engine, a, big)
    assert r.status_code == 413 and "2 MB" in r.json()["detail"], r.text
    # over the app-wide 3 MB cap the answer is the plain 413 of the framework
    assert (await upload(client, owner_engine, a, big + big)).status_code == 413

    async def chunks() -> Any:  # no Content-Length: the limit applies while reading
        for _ in range(40):
            yield b"," * 65536

    r = await client.post(
        IMP,
        params={
            "branch_id": str(a.branch_ids[0]),
            "session_id": await _session_id(owner_engine, a),
        },
        headers=_h(a),
        content=chunks(),
    )
    assert r.status_code == 413, r.text
    assert await _one(owner_engine, a, "SELECT count(*) FROM student_imports") == 0


async def test_template_and_fields(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    await _setup(client, a)
    t = await client.get(f"{IMP}/template.csv", headers=_h(a))
    assert t.status_code == 200 and t.content.startswith(b"\xef\xbb\xbf")
    example = await upload(client, owner_engine, a, t.content)
    assert ("first_name", "example") in issues(example.json(), 2)

    report = await checked(
        client,
        owner_engine,
        a,
        kid("Good", date_of_birth="25/03/2015", cls="grade 5", section="a", gender="Male"),
        kid("", gender="boy", date_of_birth="3/5/2015", admitted_on="2026-02-30"),
        kid("x" * 101, last_name="y" * 101, admission_no="n" * 41),
        kid("P", phone="3.0E+10", cnic="123", relation="uncle", roll_no="1x"),
        {"first_name": "NoGuardian"},
        {"first_name": "Half", "phone": "0300-1234567"},
        kid("C", cls="Grade 9", section="A"),
        kid("S", cls="Grade 5", section="Z"),
        kid("R", roll_no="3"),
        kid("O", cls="Grade 5"),
    )
    assert row_of(report, 2)["status"] == "ready"
    assert issues(report, 3) >= {
        ("first_name", "required"),
        ("gender", "choice"),
        ("date_of_birth", "date"),
        ("admitted_on", "date"),
    }
    assert issues(report, 4) >= {
        ("first_name", "too_long"),
        ("last_name", "too_long"),
        ("admission_no", "too_long"),
    }
    assert issues(report, 5) >= {
        ("phone", "phone"),
        ("cnic", "cnic"),
        ("relation", "choice"),
        ("roll_no", "roll_no"),
    }
    assert issues(report, 6) == {("guardian_name", "required")}
    assert ("guardian_name", "required") in issues(report, 7)
    assert issues(report, 8) == {("class", "unknown_class")}
    assert issues(report, 9) == {("section", "unknown_section")}
    assert issues(report, 10) == {("roll_no", "needs_section")}
    assert issues(report, 11) == {("section", "required")}
    assert report["totals"]["rows"] == 10 and report["totals"]["errors"] == 9
    # nothing is created by a check; no class was made for the unknown one
    assert await _counts(owner_engine, a) == (0, 0, 0, 0, 0)
    assert await _one(owner_engine, a, "SELECT count(*) FROM classes") == 1


async def test_formula_cells_urdu_and_error_download(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    report = await checked(
        client,
        owner_engine,
        a,
        kid("=HYPERLINK(1)", last_name="@x", gender="??", phone="+92 300 1234567"),
        kid("محمد", last_name="علی خان", guardian_name="احمد علی", address="گلی ۱\nلاہور"),
    )
    errors = await client.get(f"{IMP}/{report['id']}/errors.csv", headers=_h(a))
    assert errors.status_code == 200 and errors.headers["cache-control"] == "no-store"
    lines = list(csv.reader(io.StringIO(errors.content.decode("utf-8-sig"))))
    assert lines[0] == [*COLUMNS, "problems"] and len(lines) == 2
    assert lines[1][1] == "'=HYPERLINK(1)" and lines[1][2] == "'@x"
    assert lines[1][COLUMNS.index("phone")] == "'+92 300 1234567"
    # fixed and uploaded again: the apostrophes and the problems column are taken off
    again = await upload(client, owner_engine, a, errors.content)
    assert again.status_code == 201, again.text
    values = again.json()["rows"][0]["values"]
    assert values["first_name"] == "=HYPERLINK(1)" and values["phone"] == "+92 300 1234567"

    report = await checked(
        client,
        owner_engine,
        a,
        kid("محمد", last_name="علی خان", guardian_name="احمد علی", address="گلی ۱\nلاہور"),
    )
    assert (await run(client, a, report)).status_code == 200
    name = await _one(owner_engine, a, "SELECT first_name || ' ' || last_name FROM students")
    assert name == "محمد علی خان"
    assert await _one(owner_engine, a, "SELECT first_name FROM guardians") == "احمد"
    assert await _one(owner_engine, a, "SELECT address FROM families") == "گلی ۱\nلاہور"


# ---------------------------------------------------------------- import


async def test_import_creates_like_the_form_and_clears_rows(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    caplog: pytest.LogCaptureFixture,
) -> None:
    a, _ = two_schools
    caplog.set_level(logging.DEBUG)
    await _setup(client, a)
    await _one(owner_engine, a, "UPDATE sections SET capacity = NULL")
    cnic = "35201-1234567-1"
    family = {"cls": "Grade 5", "section": "A", "cnic": cnic, "phone": "0300-5550000"}
    report = await checked(
        client,
        owner_engine,
        a,
        kid("Sara", admission_no="STU-000002", roll_no="1", address="House 9", **family),
        {"first_name": "Omar", "cnic": cnic, "guardian_name": "Aslam Khan", "relation": "father"},
        kid("Zed", cls="Grade 5", section="A"),
        kid("Hina", guardian_name="Bano", relation="mother", family_no="OLD-7"),
        {"first_name": "Bilal", "family_no": "OLD-7"},
    )
    assert report["totals"]["to_import"] == 5, report
    assert row_of(report, 3)["family"]["with_rows"] == [2]
    assert row_of(report, 6)["family"] == {
        "kind": "new",
        "family_no": "OLD-7",
        "with_rows": [5],
        "suggestion": None,
        "join": False,
    }
    done = await run(client, a, report)
    assert done.status_code == 200, done.text
    assert done.json()["summary"] == {
        "imported": 5,
        "skipped": 0,
        "errors": 0,
        "families_created": 3,
        "guardians_created": 3,
    }
    assert done.json()["rows"] == [] and done.json()["status"] == "imported"
    assert await _counts(owner_engine, a) == (5, 3, 3, 5, 2)
    students = (await client.get(S, headers=_h(a))).json()["items"]
    by_name = {s["first_name"]: s for s in students}
    assert by_name["Sara"]["family_id"] == by_name["Omar"]["family_id"]
    assert by_name["Hina"]["family_id"] == by_name["Bilal"]["family_id"]
    assert by_name["Sara"]["roll_no"] == 1 and by_name["Zed"]["roll_no"] == 2
    assert by_name["Sara"]["admission_no"] == "STU-000002"
    # auto numbers skip the one typed in the file
    assert len({s["admission_no"] for s in students}) == 5
    assert by_name["Bilal"]["guardian_name"] == "Bano"
    omar = (await client.get(f"{S}/{by_name['Omar']['id']}", headers=_h(a))).json()
    assert [g["is_primary"] for g in omar["guardians"]] == [True]
    # the user's own name is in the audit, and the uploaded rows are nowhere
    actors = await _one(
        owner_engine,
        a,
        "SELECT array_agg(DISTINCT actor_user_id) FROM audit_log WHERE table_name = 'students'",
    )
    assert actors == [a.user_id]
    assert await _one(owner_engine, a, "SELECT rows IS NULL FROM student_imports")
    assert not await _one(
        owner_engine, a, "SELECT count(*) FROM audit_log WHERE table_name = 'student_imports'"
    )
    assert "Sara" not in caplog.text and cnic not in caplog.text
    # normal admission still numbers on
    r = await client.post(
        S, headers=_h(a), json={"first_name": "New", "family_id": omar["family"]["id"]}
    )
    assert r.status_code == 201, r.text


async def test_double_press_and_lost_connection(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    content = csv_bytes(kid("One"), kid("Two"))
    first = (await upload(client, owner_engine, a, content)).json()
    # the upload's answer was lost: uploading again replaces the open import
    second = (await upload(client, owner_engine, a, content)).json()
    old = (await client.get(f"{IMP}/{first['id']}", headers=_h(a))).json()
    assert old["status"] == "discarded" and old["rows"] == []
    assert (await run(client, a, first)).status_code == 409

    both = await asyncio.gather(run(client, a, second), run(client, a, second))
    assert [r.status_code for r in both] == [200, 200], [r.text for r in both]
    assert both[0].json()["summary"] == both[1].json()["summary"]
    assert (await _counts(owner_engine, a))[0] == 2
    again = await run(client, a, second)  # the answer was lost: ask again
    assert again.status_code == 200 and again.json()["summary"]["imported"] == 2
    assert (await _counts(owner_engine, a))[0] == 2
    # the very same file is refused, whoever uploads it
    r = await upload(client, owner_engine, a, content)
    assert r.status_code == 409 and "already been imported" in r.json()["detail"]
    r = await upload(client, owner_engine, a, content, branch=1)
    assert r.status_code == 409
    assert (await client.delete(f"{IMP}/{second['id']}", headers=_h(a))).status_code == 409


async def test_same_file_open_twice(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    content = csv_bytes(kid("Only"))  # no dob, phone or admission number to match on
    mine = (await upload(client, owner_engine, a, content)).json()
    other = await _user(owner_engine, a, "admin")
    theirs = (await upload(client, owner_engine, a, content, user=other)).json()
    both = await asyncio.gather(run(client, a, mine), run(client, a, theirs, other))
    assert sorted(r.status_code for r in both) == [200, 409], [r.text for r in both]
    assert (await _counts(owner_engine, a))[0] == 1


async def test_data_changed_between_check_and_import(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    _, section_id = await _setup(client, a)  # capacity 2
    h = _h(a)
    report = await checked(
        client,
        owner_engine,
        a,
        kid("Free", cls="Grade 5", section="A"),
        kid("Taken", admission_no="ADM-1"),
        kid("Twin", date_of_birth="2015-01-01"),
    )
    assert report["totals"]["ready"] == 3

    async def admit(**body: Any) -> None:
        r = await client.post(
            S, headers=h, json={"guardians": [{"first_name": "G", "relation": "father"}], **body}
        )
        assert r.status_code == 201, r.text

    async def refused(expected_row: int, column: str, code: str) -> None:
        nonlocal report
        before = await _counts(owner_engine, a)
        r = await run(client, a, report)
        assert r.status_code == 409 and "data changed" in r.json()["detail"], r.text
        assert await _counts(owner_engine, a) == before
        report = (await client.get(f"{IMP}/{report['id']}", headers=h)).json()
        assert (column, code) in issues(report, expected_row)

    await admit(first_name="X", admission_no="ADM-1")
    await refused(3, "admission_no", "taken")

    await admit(first_name="Y", section_id=section_id)
    await admit(first_name="Z", section_id=section_id)
    await refused(2, "section", "section_full")

    assert (await client.delete(f"{S}/sections/{section_id}", headers=h)).status_code == 409
    await _one(owner_engine, a, "DELETE FROM enrollments")
    assert (await client.delete(f"{S}/sections/{section_id}", headers=h)).status_code == 204
    await refused(2, "section", "unknown_section")

    await admit(first_name="Twin", dob="2015-01-01")
    before = await _counts(owner_engine, a)
    r = await run(client, a, report)
    assert r.status_code == 409 and await _counts(owner_engine, a) == before
    report = (await client.get(f"{IMP}/{report['id']}", headers=h)).json()
    assert row_of(report, 4)["status"] == "duplicate" and report["totals"]["undecided"] == 1


# ---------------------------------------------------------------- duplicates and families


async def test_duplicates_need_a_decision(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    h = _h(a)
    old = await client.post(
        S,
        headers=h,
        json={
            "first_name": "Ali",
            "last_name": "Raza",
            "dob": "2015-03-04",
            "admission_no": "A-1",
            "guardians": [
                {
                    "first_name": "G",
                    "relation": "father",
                    "phone": "0300-7654321",
                    "cnic": "3520112345671",
                }
            ],
        },
    )
    assert old.status_code == 201
    report = await checked(
        client,
        owner_engine,
        a,
        kid("ALI", last_name=" raza", date_of_birth="04/03/2015"),
        kid("Ali", phone="+92 300 7654321"),
        kid("Ali", cnic="35201-1234567-1", guardian_name="G"),
        kid("Ali", last_name="Raza"),  # only the name: not a duplicate
        kid("Twin", date_of_birth="2016-01-01"),
        kid("Twin", date_of_birth="2016-01-01"),
        kid("New", admission_no="A-1"),
        kid("N1", admission_no="B-1"),
        kid("N2", admission_no="B-1"),
    )
    assert [m["reason"] for m in row_of(report, 2)["matches"]] == ["name_dob"]
    assert row_of(report, 2)["matches"][0]["admission_no"] == "A-1"
    assert [m["reason"] for m in row_of(report, 3)["matches"]] == ["name_phone"]
    assert [m["reason"] for m in row_of(report, 4)["matches"]] == ["name_cnic"]
    assert row_of(report, 5)["status"] == "ready"
    assert row_of(report, 6)["matches"] == [
        {
            "row_no": 7,
            "admission_no": None,
            "name": None,
            "visible": True,
            "reason": "name_dob",
        }
    ]
    assert issues(report, 8) == {("admission_no", "taken")}
    assert issues(report, 9) == issues(report, 10) == {("admission_no", "twice")}
    assert report["totals"]["undecided"] == 5
    r = await run(client, a, report)
    assert r.status_code == 409 and "decide" in r.json()["detail"]
    bad = await client.put(
        f"{IMP}/{report['id']}/decisions",
        headers=h,
        json={"decisions": [{"row_no": 5, "duplicate": "skip"}]},
    )
    assert bad.status_code == 422
    report = await decide(
        client,
        a,
        report,
        {"row_no": 2, "duplicate": "skip"},
        {"row_no": 3, "duplicate": "skip"},
        {"row_no": 4, "duplicate": "new"},
        {"row_no": 6, "duplicate": "new"},
        {"row_no": 7, "duplicate": "skip"},
    )
    assert report["totals"] == {
        "rows": 9,
        "ready": 1,
        "errors": 3,
        "duplicates": 5,
        "undecided": 0,
        "skipped": 3,
        "to_import": 3,
    }
    done = await run(client, a, report)
    assert done.status_code == 200, done.text
    assert done.json()["summary"]["imported"] == 3 and done.json()["summary"]["skipped"] == 3
    # nothing was merged into or written over the existing student
    assert await _one(owner_engine, a, "SELECT count(*) FROM students") == 4
    assert (
        await _one(owner_engine, a, "SELECT count(*) FROM students WHERE admission_no = 'A-1'") == 1
    )


async def test_families_join_and_phone_only_suggests(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    h = _h(a)
    old = (
        await client.post(
            S,
            headers=h,
            json={
                "first_name": "Elder",
                "guardians": [
                    {
                        "first_name": "Aslam",
                        "last_name": "Khan",
                        "relation": "father",
                        "cnic": "35201-7777777-7",
                        "phone": "0301-1111111",
                    }
                ],
            },
        )
    ).json()
    no = old["family"]["family_no"]
    report = await checked(
        client,
        owner_engine,
        a,
        {"first_name": "ByNumber", "family_no": no},
        kid("ByCnic", cnic="3520177777777"),
        kid("ByPhone", phone="03011111111"),
        kid("First", phone="0302-2222222"),
        kid("Second", phone="0302-2222222"),
        kid("Clash", family_no="OTHER", cnic="35201-7777777-7"),
    )
    assert row_of(report, 2)["family"]["kind"] == "existing"
    assert row_of(report, 3)["family"]["kind"] == "existing"
    assert row_of(report, 4)["family"]["suggestion"] == {"family_no": no, "row_no": None}
    assert row_of(report, 4)["family"]["kind"] == "new"
    assert row_of(report, 6)["family"]["suggestion"] == {"family_no": None, "row_no": 5}
    assert issues(report, 7) == {("family_no", "family_conflict")}  # and spoils no other row
    joined = await decide(
        client,
        a,
        report,
        {"row_no": 4, "join_family": True},
        {"row_no": 6, "join_family": True},
    )
    assert joined["token"] != report["token"]
    assert (await run(client, a, report)).status_code == 409  # not what was decided on
    done = await run(client, a, joined)
    assert done.status_code == 200, done.text
    assert done.json()["summary"]["families_created"] == 1
    assert done.json()["summary"]["guardians_created"] == 1  # the existing father is reused
    students = (await client.get(S, headers=h)).json()["items"]
    family = {s["first_name"]: s["family_id"] for s in students}
    assert family["ByNumber"] == family["ByCnic"] == family["ByPhone"] == old["family"]["id"]
    assert family["First"] == family["Second"] != old["family"]["id"]


async def test_capacity_and_rolls_within_the_file(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    await _setup(client, a)  # capacity 2
    place = {"cls": "Grade 5", "section": "A"}
    report = await checked(
        client,
        owner_engine,
        a,
        kid("A", roll_no="7", **place),
        kid("B", roll_no="7", **place),
        kid("C", **place),
        kid("D", **place),
    )
    assert issues(report, 3) == {("roll_no", "roll_taken")}
    assert issues(report, 5) == {("section", "section_full")}
    assert (await run(client, a, report)).status_code == 200
    rolls = await _one(owner_engine, a, "SELECT array_agg(roll_no ORDER BY 1) FROM enrollments")
    assert rolls == [7, 8]


# ---------------------------------------------------------------- isolation and scope


async def test_other_school_never_matches_or_appears(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    await _setup(client, b)
    row = kid(
        "Same",
        admission_no="X-1",
        date_of_birth="2014-02-02",
        phone="0300-9999999",
        cnic="35201-9999999-9",
    )
    in_b = await checked(client, owner_engine, b, row)
    assert (await run(client, b, in_b)).status_code == 200
    report = await checked(client, owner_engine, a, row)  # the very same bytes
    r = report["rows"][0]
    assert r["status"] == "ready" and r["matches"] == [] and r["family"]["suggestion"] is None
    # B's class does not exist for A
    other = await checked(client, owner_engine, a, kid("K", cls="Grade 5", section="A"))
    assert issues(other, 2) == {("class", "unknown_class")}
    for method, path, body in (
        ("GET", "", None),
        ("GET", "/errors.csv", None),
        ("DELETE", "", None),
        ("POST", "/run", {"token": "x"}),
        ("PUT", "/decisions", {"decisions": [{"row_no": 2, "join_family": False}]}),
    ):
        resp = await client.request(method, f"{IMP}/{in_b['id']}{path}", headers=_h(a), json=body)
        assert resp.status_code == 404, (method, path, resp.text)
    listed = (await client.get(IMP, headers=_h(a))).json()
    assert in_b["id"] not in {i["id"] for i in listed}
    # B's branch / session ids in A's upload
    for branch, session in (
        (b.branch_ids[0], await _session_id(owner_engine, a)),
        (a.branch_ids[0], await _session_id(owner_engine, b)),
    ):
        resp = await client.post(
            IMP,
            params={"branch_id": str(branch), "session_id": session},
            headers=_h(a),
            content=csv_bytes(kid("K")),
        )
        assert resp.status_code == 404


async def test_branch_scope(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    far = await client.post(
        S,
        headers=_h(a),
        json={
            "first_name": "Far",
            "dob": "2013-01-01",
            "admission_no": "FAR-1",
            "branch_id": str(a.branch_ids[1]),
            "guardians": [
                {
                    "first_name": "G",
                    "relation": "father",
                    "phone": "0300-4444444",
                    "cnic": "35201-4444444-4",
                }
            ],
        },
    )
    assert far.status_code == 201
    no = far.json()["family"]["family_no"]
    clerk = await _user(owner_engine, a, "principal", a.branch_ids[0])
    report = await checked(
        client,
        owner_engine,
        a,
        kid("Far", date_of_birth="2013-01-01"),
        kid("Taken", admission_no="FAR-1"),
        kid("Sib", family_no=no),
        kid("Sib2", cnic="35201-4444444-4"),
        kid("Phone", phone="0300-4444444"),
        user=clerk,
    )
    match = row_of(report, 2)["matches"][0]
    assert match == {
        "row_no": None,
        "admission_no": None,
        "name": None,
        "visible": False,
        "reason": "hidden",
    }
    assert issues(report, 3) == {("admission_no", "taken")}
    assert issues(report, 4) == {("family_no", "family_hidden")}
    assert issues(report, 5) == {("cnic", "family_hidden")}
    assert row_of(report, 6)["family"]["suggestion"] is None
    # their own branch only
    denied = await upload(client, owner_engine, a, csv_bytes(kid("K")), branch=1, user=clerk)
    assert denied.status_code == 404
    mine = await checked(client, owner_engine, a, kid("Admins"), branch=1)
    for method, path in (("GET", ""), ("GET", "/errors.csv"), ("DELETE", "")):
        resp = await client.request(method, f"{IMP}/{mine['id']}{path}", headers=_h(a, clerk))
        assert resp.status_code == 404
    assert (await run(client, a, mine, clerk)).status_code == 404
    listed = (await client.get(IMP, headers=_h(a, clerk))).json()
    assert [i["id"] for i in listed] == [report["id"]]


async def test_permission_and_module(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    teacher = await _user(owner_engine, a, "teacher")
    assert (await client.get(f"{IMP}/template.csv", headers=_h(a, teacher))).status_code == 403
    r = await upload(client, owner_engine, a, csv_bytes(kid("K")), user=teacher)
    assert r.status_code == 403
    assert (await client.get(IMP, headers={"Host": a.host})).status_code == 401
    await _one(owner_engine, a, "UPDATE tenant_modules SET enabled = false")
    assert (await client.get(IMP, headers=_h(a))).status_code == 403
    r = await upload(client, owner_engine, a, csv_bytes(kid("K")))
    assert r.status_code == 403


# ---------------------------------------------------------------- personal data, speed


async def test_rows_cleared_on_discard_and_expiry(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a, b = two_schools
    h = _h(a)
    report = await checked(client, owner_engine, a, kid("Gone", phone="0300-1234567"))
    assert (await client.delete(f"{IMP}/{report['id']}", headers=h)).status_code == 204
    assert (await client.delete(f"{IMP}/{report['id']}", headers=h)).status_code == 204
    assert await _one(owner_engine, a, "SELECT rows IS NULL FROM student_imports")
    assert (await run(client, a, report)).status_code == 409

    old = await checked(client, owner_engine, a, kid("Old"))
    fresh = await checked(client, owner_engine, b, kid("Fresh"))
    async with owner_engine.begin() as conn:  # make A's upload 8 days old
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("ALTER TABLE student_imports DISABLE TRIGGER audit_stamp"))
        await conn.execute(
            text(
                "UPDATE student_imports SET created_at = now() - CAST(:d AS interval)"
                " WHERE id = :id"
            ),
            {"d": timedelta(days=8), "id": old["id"]},
        )
        await conn.execute(text("ALTER TABLE student_imports ENABLE TRIGGER audit_stamp"))
    seen = (await client.get(f"{IMP}/{old['id']}", headers=h)).json()
    assert seen["status"] == "expired" and seen["rows"] == []
    assert (await run(client, a, old)).status_code == 409
    assert await imports.purge_expired(app_engine) >= 1
    assert await _one(
        owner_engine,
        a,
        "SELECT status = 'expired' AND rows IS NULL FROM student_imports WHERE id = :id",
        id=old["id"],
    )
    assert (await client.get(f"{IMP}/{fresh['id']}", headers=_h(b))).json()["rows"]


def test_keys_and_pure_check() -> None:
    assert phone_key("+92 300-1234567") == phone_key("0092 3001234567") == "03001234567"
    assert cnic_key("35201-1234567-1") == "3520112345671"
    assert cnic_key("00000-0000000-0") == ""
    empty = Snapshot([], [], [], [], [], {}, {}, None, None)
    raws = parse_file(csv_bytes(kid("A"), bom=False))
    assert check(raws, empty, {}).rows[0].status == "ready"
    # the same child 2000 times over: matches are capped, not 4 million
    same = parse_file(csv_bytes(*[kid("Ali", phone="0300-1111111")] * 2000))
    start = time.perf_counter()
    result = check(same, empty, {})
    assert time.perf_counter() - start < 5
    assert {len(r.matches) for r in result.rows} == {10}


async def test_timing_2000_rows(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    await _setup(client, a)
    await _one(owner_engine, a, "UPDATE sections SET capacity = NULL")
    rows = [
        kid(
            f"Child{i}",
            last_name=f"Family{i // 2}",
            date_of_birth="2015-05-05",
            cls="Grade 5",
            section="A",
            phone=f"0300-{i // 2:07d}",
            cnic=f"35201-{i // 2:07d}-1",
            address="House 1, Street 2, Lahore",
        )
        for i in range(2000)
    ]
    content = csv_bytes(*rows)
    start = time.perf_counter()
    r = await upload(client, owner_engine, a, content)
    checked_in = time.perf_counter() - start
    assert r.status_code == 201, r.text
    report = r.json()
    assert report["totals"]["to_import"] == 2000

    ticks: list[float] = []

    async def other_user() -> None:
        while True:
            t = time.perf_counter()
            await asyncio.sleep(0.02)
            ticks.append(time.perf_counter() - t - 0.02)

    beat = asyncio.create_task(other_user())
    start = time.perf_counter()
    done = await run(client, a, report)
    imported_in = time.perf_counter() - start
    beat.cancel()
    assert done.status_code == 200, done.text
    assert done.json()["summary"]["imported"] == 2000
    assert done.json()["summary"]["families_created"] == 1000
    print(  # noqa: T201
        f"2000 rows: check {checked_in:.2f}s, import {imported_in:.2f}s,"
        f" longest loop stall {max(ticks):.2f}s, file {len(content)} bytes"
    )
    # 10 s is the target; the margin keeps a busy CI machine from failing the run
    assert checked_in < 20 and imported_in < 30
    start = time.perf_counter()
    again = await upload(client, owner_engine, a, csv_bytes(*rows[:1999]))  # all duplicates now
    print(f"2000 rows against 2000 students: check {time.perf_counter() - start:.2f}s")  # noqa: T201
    assert again.status_code == 201 and again.json()["totals"]["duplicates"] == 1999


# ---------------------------------------------------------------- security review S1-S11


async def test_slow_uploads_hold_no_database_connection(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S1: 24 uploads that have sent one byte, a pool of 2: another school is not slowed."""
    a, b = two_schools
    session_id = await _session_id(owner_engine, a)
    engine = create_async_engine(
        get_settings().database_url.get_secret_value(),
        poolclass=AsyncAdaptedQueuePool,
        pool_size=2,
        max_overflow=0,
        pool_timeout=10,
    )
    app.state.sessionmaker = async_sessionmaker(engine, expire_on_commit=False)
    gate = asyncio.Event()
    content = csv_bytes(kid("Slow"))

    async def slowly() -> Any:
        yield content[:1]
        await gate.wait()
        yield content[1:]

    users = [await _user(owner_engine, a, "admin") for _ in range(3)]

    def send(user: UUID) -> Any:
        return client.post(
            IMP,
            params={"branch_id": str(a.branch_ids[0]), "session_id": session_id},
            headers=_h(a, user),
            content=slowly(),
        )

    uploads = [asyncio.create_task(send(u)) for u in users for _ in range(8)]
    try:
        await asyncio.sleep(0.5)
        for school in (b, a):
            start = time.perf_counter()
            r = await asyncio.wait_for(client.get(S, headers=_h(school)), 5)
            assert r.status_code == 200 and time.perf_counter() - start < 3
        assert not any(u.done() for u in uploads)
    finally:
        gate.set()
        done = await asyncio.gather(*uploads)
        await engine.dispose()
    codes = [r.status_code for r in done]
    assert codes == [201] * 24, codes


async def test_body_is_not_read_without_a_signed_token(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools

    async def never() -> Any:
        await asyncio.Event().wait()
        yield b""

    for headers in ({"Host": a.host}, {"Host": a.host, "Authorization": "Bearer a.b.c"}):
        r = await asyncio.wait_for(
            client.post(
                IMP,
                params={"branch_id": str(a.branch_ids[0]), "session_id": str(uuid4())},
                headers=headers,
                content=never(),
            ),
            5,
        )
        assert r.status_code == 401, r.text


async def test_placeholders_and_family_size(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S2: 400 rows with family number N/A or one shared number."""
    a, _ = two_schools

    def rows(number: str) -> list[dict[str, str]]:
        return [kid(f"C{i}", family_no=number, guardian_name=f"Parent {i}") for i in range(400)]

    start = time.perf_counter()
    report = await checked(client, owner_engine, a, *rows("F-1"))
    assert report["totals"]["errors"] == 400
    assert issues(report, 2) == {("family_no", "family_too_big")}
    report = await checked(client, owner_engine, a, *rows("N/A"))
    assert report["totals"]["ready"] == 400
    assert report["rows"][0]["values"]["family_no"] == ""
    done = await run(client, a, report)
    assert done.json()["summary"]["families_created"] == 400, done.text
    assert await _counts(owner_engine, a) == (400, 400, 400, 400, 0)
    assert time.perf_counter() - start < 30

    report = await checked(
        client,
        owner_engine,
        a,
        kid(
            "P",
            last_name="-",
            phone="nil",
            cnic="00000-0000000-0",
            admission_no="0",
            roll_no="0",
            address="--",
            gender="None",
        ),
    )
    values = report["rows"][0]["values"]
    empty = ("last_name", "phone", "cnic", "admission_no", "roll_no", "address", "gender")
    assert report["rows"][0]["status"] == "ready" and not any(values[c] for c in empty)

    # twelve rows of one family are fine; thirteen guardians with the existing ones are not
    report = await checked(
        client, owner_engine, a, *[kid(f"S{i}", family_no="BIG") for i in range(12)]
    )
    assert report["totals"]["ready"] == 12
    assert (await run(client, a, report)).status_code == 200
    report = await checked(
        client,
        owner_engine,
        a,
        *[kid(f"T{i}", family_no="BIG", guardian_name=f"Aunt {i}") for i in range(12)],
    )
    assert issues(report, 2) == {("guardian_name", "too_many_guardians")}


async def test_long_cells_are_refused_before_any_work(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S3: a 120 KB cell of combining marks used to freeze the event loop for seconds."""
    a, _ = two_schools
    await _setup(client, a)
    marks = "a" + "\u0301\u0316" * 30_000  # 120 KB
    for column in ("cls", "section", "first_name", "address"):
        start = time.perf_counter()
        r = await upload(client, owner_engine, a, csv_bytes(kid("K", **{column: marks})))
        assert r.status_code == 422 and "longer than 500" in r.json()["detail"], r.text
        assert time.perf_counter() - start < 2
    assert (
        await upload(client, owner_engine, a, csv_bytes(kid("K", address="a" * 501)))
    ).status_code == 422
    report = await checked(client, owner_engine, a, kid("K", address="=" + "a" * 499))
    assert report["totals"]["ready"] == 1
    start = time.perf_counter()
    heavy = [kid("K", cls=marks[:100], section=marks[:100])] * 2000
    assert (await upload(client, owner_engine, a, csv_bytes(*heavy))).status_code == 201
    assert time.perf_counter() - start < 15


async def test_typed_numbers_never_block_later_admissions(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S4: STU-000001..000060 and FAM-00001..00060 typed in a file."""
    a, _ = two_schools
    h = _h(a)
    rows = [
        kid(f"T{i}", admission_no=f"STU-{i:06d}", family_no=f"FAM-{i:05d}") for i in range(1, 61)
    ]
    rows.append(kid("Huge", admission_no="STU-999999999", family_no="FAM-999999999"))
    assert (await run(client, a, await checked(client, owner_engine, a, *rows))).status_code == 200
    guardian = {"first_name": "G", "relation": "father"}
    r = await client.post(S, headers=h, json={"first_name": "Form", "guardians": [guardian]})
    assert r.status_code == 201, r.text
    assert r.json()["admission_no"] == "STU-000061"
    assert r.json()["family"]["family_no"] == "FAM-00061"
    assert (
        await run(client, a, await checked(client, owner_engine, a, kid("One")))
    ).status_code == 200
    numbers = await _one(
        owner_engine,
        a,
        "SELECT array_agg(admission_no) FROM students WHERE first_name IN ('Form', 'One')",
    )
    assert sorted(numbers) == ["STU-000061", "STU-000062"]


async def test_one_cnic_two_guardian_names(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S5: nobody's parent is dropped."""
    a, _ = two_schools
    dummy = "11111-1111111-1"
    report = await checked(
        client,
        owner_engine,
        a,
        kid("A", cnic=dummy, guardian_name="Akram Ali", phone="0300-1000001"),
        kid("B", cnic=dummy, guardian_name="Bashir Shah", phone="0300-1000002"),
    )
    assert report["totals"]["ready"] == 2
    assert (await run(client, a, report)).status_code == 200
    assert await _counts(owner_engine, a) == (2, 2, 2, 2, 0)

    real = "35201-1234567-1"
    report = await checked(
        client,
        owner_engine,
        a,
        kid("C", cnic=real, guardian_name="Akram Ali"),
        kid("D", cnic=real, guardian_name="Bashir Shah"),
        kid("E"),
    )
    assert issues(report, 2) == issues(report, 3) == {("cnic", "cnic_name")}
    assert "this file" in row_of(report, 2)["issues"][0]["message"]
    assert row_of(report, 4)["status"] == "ready"
    report = await checked(client, owner_engine, a, kid("C", cnic=real, guardian_name="Akram Ali"))
    assert (await run(client, a, report)).status_code == 200
    report = await checked(
        client,
        owner_engine,
        a,
        kid("D", cnic=real, guardian_name="Bashir Shah"),
        kid("F", cnic=real, guardian_name=" akram  ALI "),
    )
    assert issues(report, 2) == {("cnic", "cnic_name")}
    assert "school" in row_of(report, 2)["issues"][0]["message"]
    assert row_of(report, 3)["family"]["kind"] == "existing"


async def test_upload_limits(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S6."""
    a, _ = two_schools
    await checked(client, owner_engine, a, kid("First"))
    for i in range(19):
        await checked(client, owner_engine, a, kid(f"U{i}"))
    r = await upload(client, owner_engine, a, csv_bytes(kid("More")))
    assert r.status_code == 429 and "20 in an hour" in r.json()["detail"], r.text
    other = await _user(owner_engine, a, "admin")  # the limit is per user
    await checked(client, owner_engine, a, kid("Other"), user=other)

    async with owner_engine.begin() as conn:  # an hour later, with 60 in the day
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("ALTER TABLE student_imports DISABLE TRIGGER audit_stamp"))
        await conn.execute(text("UPDATE student_imports SET created_at = now() - interval '2 h'"))
        for _ in range(2):
            await conn.execute(
                text(
                    "INSERT INTO student_imports (branch_id, session_id, status, file_sha256,"
                    " row_count, created_at, created_by, updated_at, updated_by)"
                    " SELECT branch_id, session_id, 'discarded', 'x', 1, created_at, created_by,"
                    " updated_at, updated_by FROM student_imports WHERE created_by = :u"
                    " LIMIT 20"
                ),
                {"u": a.user_id},
            )
        await conn.execute(text("ALTER TABLE student_imports ENABLE TRIGGER audit_stamp"))
    r = await upload(client, owner_engine, a, csv_bytes(kid("More")))
    assert r.status_code == 429 and "60 in a day" in r.json()["detail"], r.text


async def test_common_names_import_and_guessing_finds_nothing(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S6: many pupils share a name; 2,000 guesses at a hidden student's details find nothing."""
    a, _ = two_schools
    far = await client.post(
        S,
        headers=_h(a),
        json={
            "first_name": "Muhammad",
            "last_name": "Ali",
            "dob": "2013-05-05",
            "branch_id": str(a.branch_ids[1]),
            "guardians": [{"first_name": "G", "relation": "father", "phone": "0300-4440000"}],
        },
    )
    assert far.status_code == 201
    clerk = await _user(owner_engine, a, "principal", a.branch_ids[0])
    born = [(date(2009, 1, 1) + timedelta(days=i)).isoformat() for i in range(2000)]
    assert "2013-05-05" in born
    dates = [kid("Muhammad", last_name="Ali", date_of_birth=d) for d in born]
    phones = [kid("Muhammad", phone=f"0300-444{i:04d}") for i in range(2000)]
    for probe in (dates, phones):
        report = await checked(client, owner_engine, a, *probe, user=clerk)
        assert report["other_branch_matches_limited"] is True
        assert report["totals"]["ready"] == 2000, report["totals"]
        assert not any(r["matches"] or r["issues"] for r in report["rows"])
    # somebody who sees every branch still gets the match
    report = await checked(client, owner_engine, a, *dates)
    assert report["other_branch_matches_limited"] is False
    assert report["totals"]["duplicates"] == 1
    # up to five guesses are answered as before, without saying anything about the student
    report = await checked(client, owner_engine, a, dates[born.index("2013-05-05")], user=clerk)
    assert report["rows"][0]["matches"][0]["reason"] == "hidden"
    assert report["other_branch_matches_limited"] is False

    forty = [kid("Hamza", last_name="Khan", date_of_birth=d) for d in born[:40]]
    for user, rows in ((None, forty), (clerk, [{**r, "last_name": "Shah"} for r in forty])):
        report = await checked(client, owner_engine, a, *rows, user=user)
        assert report["totals"]["ready"] == 40, report["totals"]
        done = await run(client, a, report, user)
        assert done.status_code == 200 and done.json()["summary"]["imported"] == 40


async def test_decisions_are_bounded(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S7."""
    a, _ = two_schools
    report = await checked(client, owner_engine, a, kid("A"))
    url = f"{IMP}/{report['id']}/decisions"
    for decision in (
        {"row_no": 99, "duplicate": None},
        {"row_no": 99},
        {"row_no": 99, "join_family": False},
        {"row_no": 1, "duplicate": None},
        {"row_no": 10**12, "duplicate": None},
    ):
        r = await client.put(url, headers=_h(a), json={"decisions": [decision]})
        assert r.status_code == 422, (decision, r.text)
    big = {"decisions": [{"row_no": 2, "x": "y" * 300_000}]}
    assert (await client.put(url, headers=_h(a), json=big)).status_code == 413
    assert await _one(owner_engine, a, "SELECT decisions IS NULL FROM student_imports")


async def test_same_name_and_family_number_is_a_possible_duplicate(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S9: the same child in two slightly different files, no birth date, phone or CNIC."""
    a, _ = two_schools
    first = await checked(client, owner_engine, a, kid("Ali", last_name="Raza", family_no="OLD-1"))
    assert (await run(client, a, first)).status_code == 200
    report = await checked(
        client,
        owner_engine,
        a,
        kid("ali", last_name="RAZA", family_no="OLD-1", address="x"),
        kid("Sana", family_no="OLD-1"),
    )
    assert [m["reason"] for m in row_of(report, 2)["matches"]] == ["name_family"]
    assert row_of(report, 3)["status"] == "ready"


async def test_only_current_and_coming_sessions(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S10."""
    a, _ = two_schools
    add = (
        "INSERT INTO academic_sessions (name, starts_on, ends_on, is_current)"
        " VALUES (:n, :s, :e, false) RETURNING id"
    )
    today = date.today()
    old = await _one(owner_engine, a, add, n="2020", s=date(2020, 4, 1), e=date(2021, 3, 31))
    coming = await _one(
        owner_engine,
        a,
        add,
        n="next",
        s=today + timedelta(days=200),
        e=today + timedelta(days=500),
    )

    async def into(session_id: UUID) -> httpx.Response:
        return await client.post(
            IMP,
            params={"branch_id": str(a.branch_ids[0]), "session_id": str(session_id)},
            headers=_h(a),
            content=csv_bytes(kid("A")),
        )

    r = await into(old)
    assert r.status_code == 422 and "has ended" in r.json()["detail"], r.text
    report = await into(coming)
    assert report.status_code == 201, report.text
    await _one(
        owner_engine,
        a,
        "UPDATE academic_sessions SET starts_on = '2020-04-01', ends_on = '2021-03-31'"
        " WHERE id = :id",
        id=coming,
    )
    r = await run(client, a, report.json())
    assert r.status_code == 409 and "has ended" in r.json()["detail"]
    assert (await _counts(owner_engine, a))[0] == 0


async def test_cleanup_goes_on_and_logs_no_values(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """S11."""
    a, b = two_schools
    real = set_job_context

    async def failing(conn: Any, tenant_id: UUID) -> None:
        if tenant_id == a.id:
            raise RuntimeError("secret-value")
        await real(conn, tenant_id)

    monkeypatch.setattr(imports, "set_job_context", failing)
    for school in two_schools:
        await checked(client, owner_engine, school, kid("Old"))
    async with owner_engine.begin() as conn:
        await conn.execute(text("ALTER TABLE student_imports DISABLE TRIGGER audit_stamp"))
        for school in two_schools:
            await set_context(conn, school.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE student_imports SET created_at = now() - interval '8 days'")
            )
        await conn.execute(text("ALTER TABLE student_imports ENABLE TRIGGER audit_stamp"))
    await imports.purge_expired(app_engine)
    status = "SELECT status FROM student_imports"
    assert await _one(owner_engine, b, status) == "expired"
    assert await _one(owner_engine, a, status) == "checked"
    assert str(a.id) in caplog.text and "secret-value" not in caplog.text

    async def broken(db: Any, *args: Any) -> None:
        await db.session.execute(text("SELECT CAST(:v AS integer)"), {"v": "secret-value"})

    monkeypatch.setattr(imports, "_write", broken)
    report = await checked(client, owner_engine, b, kid("New"))
    r = await run(client, b, report)
    assert r.status_code == 500 and r.json() == {"detail": "the import failed"}
    assert "database error" in caplog.text and "secret-value" not in caplog.text


# ---------------------------------------------------------------- re-check: S12, S6b


@asynccontextmanager
async def small_pool(size: int) -> AsyncIterator[None]:
    """The app on a real pool of `size` connections (tests otherwise open one per request)."""
    engine = create_async_engine(
        get_settings().database_url.get_secret_value(),
        poolclass=AsyncAdaptedQueuePool,
        pool_size=size,
        max_overflow=0,
        pool_timeout=30,
    )
    before = app.state.sessionmaker
    app.state.sessionmaker = async_sessionmaker(engine, expire_on_commit=False)
    try:
        yield
    finally:
        app.state.sessionmaker = before
        await engine.dispose()


async def test_parallel_requests_do_not_stop_other_schools(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S12: 30 parallel GET and PUT on a 2,000-row file."""
    a, b = two_schools
    report = await checked(client, owner_engine, a, *[kid(f"K{i}") for i in range(2000)])
    url = f"{IMP}/{report['id']}"
    users = [a.user_id] + [await _user(owner_engine, a, "admin") for _ in range(5)]

    def request(i: int, user: UUID) -> Any:
        if i % 2:
            body = {"decisions": [{"row_no": 2, "join_family": False}]}
            return client.put(f"{url}/decisions", headers=_h(a, user), json=body)
        return client.get(url, headers=_h(a, user))

    async def measure(pool: int, senders: list[UUID], each: int) -> list[int]:
        async with small_pool(pool):
            tasks = [asyncio.create_task(request(i, u)) for u in senders for i in range(each)]
            await asyncio.sleep(0.3)
            waits = []
            while not all(t.done() for t in tasks):
                start = time.perf_counter()
                r = await client.get(S, headers=_h(b))
                waits.append(time.perf_counter() - start)
                assert r.status_code == 200
                await asyncio.sleep(0.5)
            print(  # noqa: T201
                f"{len(senders)} user(s), {len(tasks)} requests: other school waited at most"
                f" {max(waits):.2f}s"
            )
            assert max(waits) < 2
            return [t.result().status_code for t in tasks]

    # one user: one connection however many requests, the rest refused at once
    codes = await measure(2, users[:1], 30)
    assert sorted(codes) == [200] * 8 + [429] * 22, codes
    # six users: two run, the others wait without a connection, nobody sees an error
    codes = await measure(3, users, 3)
    assert codes == [200] * 18, codes
    assert imports.GATE.idle()


async def test_two_tabs_and_quick_clicks(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    report = await checked(client, owner_engine, a, kid("A"), kid("B"))
    url = f"{IMP}/{report['id']}"
    body = {"decisions": [{"row_no": 2, "join_family": False}]}
    both = await asyncio.gather(
        client.get(url, headers=_h(a)),
        client.put(f"{url}/decisions", headers=_h(a), json=body),
        client.get(url, headers=_h(a)),
        client.get(f"{url}/errors.csv", headers=_h(a)),
        run(client, a, report),
        run(client, a, report),
        client.get(url, headers=_h(a)),
    )
    assert [r.status_code for r in both if r.status_code not in (200, 409)] == []
    assert (await _counts(owner_engine, a))[0] == 2
    assert imports.GATE.idle()


async def test_turns_are_given_back_on_errors_timeouts_and_disconnects(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    a, _ = two_schools
    report = await checked(client, owner_engine, a, kid("A"))
    url = f"{IMP}/{report['id']}"

    # ordinary errors: unknown import, bad file, a database error inside the import
    assert (await client.get(f"{IMP}/{uuid4()}", headers=_h(a))).status_code == 404
    assert (await upload(client, owner_engine, a, b"nonsense")).status_code == 422

    async def broken(db: Any, *args: Any) -> None:
        await db.session.execute(text("SELECT CAST('x' AS integer)"))

    with monkeypatch.context() as m:
        m.setattr(imports, "_write", broken)
        assert (await run(client, a, report)).status_code == 500
    assert imports.GATE.idle()

    # waiting too long answers 503; a cancelled request lets the next one in
    running = asyncio.Event()

    async def stuck(*args: Any) -> None:
        running.set()
        await asyncio.Event().wait()

    with monkeypatch.context() as m:
        m.setattr(imports, "_checked", stuck)
        m.setattr(imports.GATE, "wait", 0.3)
        first = asyncio.create_task(client.get(url, headers=_h(a)))
        await asyncio.wait_for(running.wait(), 5)
        second = await client.get(url, headers=_h(a))
        assert second.status_code == 503 and second.headers["retry-after"] == "5"
        first.cancel()
        with suppress(asyncio.CancelledError):
            await first
    assert imports.GATE.idle()
    assert (await client.get(url, headers=_h(a))).status_code == 200

    # the upload stops sending, or goes away
    async def stalls() -> Any:
        yield b"a"
        await asyncio.Event().wait()

    with monkeypatch.context() as m:
        m.setattr(body_reading, "READ_SECONDS", 0.3)
        r = await client.post(
            IMP,
            params={"branch_id": str(a.branch_ids[0]), "session_id": str(uuid4())},
            headers=_h(a),
            content=stalls(),
        )
        assert r.status_code == 408, r.text

    sent: list[Any] = []
    messages = [{"type": "http.request", "body": b"a", "more_body": True}]

    async def receive() -> Any:
        return messages.pop() if messages else {"type": "http.disconnect"}

    async def send(message: Any) -> None:
        sent.append(message)

    headers = [(k.lower().encode(), v.encode()) for k, v in _h(a).items()]
    query = f"branch_id={a.branch_ids[0]}&session_id={uuid4()}".encode()
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": IMP,
        "raw_path": IMP.encode(),
        "query_string": query,
        "headers": headers,
        "client": ("127.0.0.1", 1),
        "server": ("test", 80),
    }
    await asyncio.wait_for(app(scope, receive, send), 5)
    assert sent[0]["status"] == 400
    assert imports.GATE.idle()


async def test_one_phone_or_cnic_with_many_names_finds_nothing(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S6b: a known phone or CNIC with 2,000 first names."""
    a, _ = two_schools
    far = await client.post(
        S,
        headers=_h(a),
        json={
            "first_name": "Zoya",
            "branch_id": str(a.branch_ids[1]),
            "guardians": [
                {
                    "first_name": "Aslam",
                    "last_name": "Khan",
                    "relation": "father",
                    "phone": "0300-7000001",
                    "cnic": "35201-7000001-1",
                }
            ],
        },
    )
    assert far.status_code == 201
    clerk = await _user(owner_engine, a, "principal", a.branch_ids[0])
    names = [f"N{i}" for i in range(1999)] + ["Zoya"]
    for extra in ({"phone": "0300-7000001"}, {"cnic": "35201-7000001-1"}):
        probe = [kid(n, **extra) for n in names]
        report = await checked(client, owner_engine, a, *probe, user=clerk)
        assert report["other_branch_matches_limited"] is True
        assert not any(r["matches"] for r in report["rows"])
    report = await checked(client, owner_engine, a, *probe)  # sees every branch
    assert report["other_branch_matches_limited"] is False
    assert row_of(report, 2001)["matches"][0]["reason"] == "name_cnic"


# ---------------------------------------------------------------- re-check: S15


async def test_admissions_during_an_import_do_not_stop_other_schools(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """S15: 30 parallel admissions while a 2,000-row import holds the number counters."""
    a, b = two_schools
    report = await checked(client, owner_engine, a, *[kid(f"K{i}") for i in range(2000)])
    holding = asyncio.Event()
    real = imports._write

    async def long_write(*args: Any) -> Any:
        holding.set()  # counters and sections are locked from here to the commit
        await asyncio.sleep(8)
        return await real(*args)

    monkeypatch.setattr(imports, "_write", long_write)
    body = {"first_name": "Walk", "guardians": [{"first_name": "G", "relation": "father"}]}

    def admit() -> Any:
        return client.post(S, headers=_h(a), json=body)

    async with small_pool(20):
        running = asyncio.create_task(run(client, a, report))
        await asyncio.wait_for(holding.wait(), 20)
        start = time.perf_counter()
        admissions = [asyncio.create_task(admit()) for _ in range(30)]
        await asyncio.sleep(0.2)
        other = time.perf_counter()
        assert (await client.get(S, headers=_h(b))).status_code == 200
        waited = time.perf_counter() - other
        answers = await asyncio.gather(*admissions)
        answered = time.perf_counter() - start
        assert (await running).status_code == 200
    print(  # noqa: T201
        f"30 admissions during an import: other school waited {waited:.2f}s,"
        f" all answered in {answered:.2f}s"
    )
    assert waited < 6 and answered < 8
    for r in answers:
        assert r.status_code == 503 and r.headers["retry-after"] == "5", r.text
        assert r.json() == {"detail": "an import is running, try again in a moment"}
    assert (await _counts(owner_engine, a))[:2] == (2000, 2000)  # nothing half saved
    r = await admit()
    assert r.status_code == 201, r.text
    assert r.json()["admission_no"] == "STU-002001"


async def test_counter_wait_does_not_outlive_the_number(
    app_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    async with AsyncSession(app_engine) as session, session.begin():
        await set_context(await session.connection(), a.id, TEST_USER_ID)
        show = text("SELECT current_setting('lock_timeout')")
        before = (await session.execute(show)).scalar_one()
        db = TenantDB(tenant_id=a.id, user_id=TEST_USER_ID, session=session)
        assert await free_number(db, "admission", "STU", "students") == "STU-000001"
        assert (await session.execute(show)).scalar_one() == before


async def test_counter_timeout_rolls_back_what_was_already_written(
    app_engine: AsyncEngine, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S15: even a caller that catches the 503 and commits saves nothing."""
    a, _ = two_schools
    take = text("INSERT INTO number_sequences (key, last_value) VALUES ('admission', 0)")
    async with owner_engine.connect() as importing:  # holds the counter, like a running import
        hold = await importing.begin()
        await set_context(importing, a.id, TEST_USER_ID)
        await importing.execute(take)
        async with AsyncSession(app_engine) as session, session.begin():
            await set_context(await session.connection(), a.id, TEST_USER_ID)
            db = TenantDB(tenant_id=a.id, user_id=TEST_USER_ID, session=session)
            await session.execute(text("INSERT INTO families (family_no) VALUES ('FAM-HALF')"))
            with pytest.raises(HTTPException) as refused:
                await free_number(db, "admission", "STU", "students")
            assert refused.value.status_code == 503
            with pytest.raises(DBAPIError):  # the transaction is dead: nothing more gets in
                await session.execute(text("SELECT 1"))
        await hold.rollback()
    assert await _one(owner_engine, a, "SELECT count(*) FROM families") == 0


# ---------------------------------------------------------------- QA Q1, Q2: forms during an import


async def test_writes_behind_a_running_import_answer_503_and_save_nothing(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A real import, held open after its last write: every lock it takes is in place."""
    a, _ = two_schools
    h = _h(a)
    class_id, section_id = await _setup(client, a)
    await _one(owner_engine, a, "UPDATE sections SET capacity = NULL")  # no lock of our own
    await _one(
        owner_engine,
        a,
        "INSERT INTO tenant_modules (tenant_id, module_key, enabled) VALUES "
        "(:t, 'attendance', true)",
        t=a.id,
    )
    await _one(owner_engine, a, "UPDATE tenant_modules SET enabled = true")
    fees = "/api/v1/fees"
    head = await client.post(
        f"{fees}/heads", headers=h, json={"name": "Tuition", "frequency": "monthly"}
    )
    item = {"fee_head_id": head.json()["id"], "amount_minor": 100_000}
    r = await client.put(f"{fees}/structures/{class_id}", headers=h, json={"items": [item]})
    assert r.status_code == 200, r.text
    branch = str(a.branch_ids[0])
    session_id = await _session_id(owner_engine, a)
    other = await client.post(f"{S}/sections", headers=h, json={"class_id": class_id, "name": "B"})
    spare = other.json()["id"]
    guardian = {"first_name": "G", "relation": "father"}
    old = (
        await client.post(
            S,
            headers=h,
            json={"first_name": "Old", "section_id": section_id, "guardians": [guardian]},
        )
    ).json()
    mover = (
        await client.post(S, headers=h, json={"first_name": "Mover", "guardians": [guardian]})
    ).json()
    sheet = (await client.get(f"/api/v1/attendance/sections/{section_id}", headers=h)).json()
    marks = [{"enrollment_id": r["enrollment_id"], "status": "P"} for r in sheet["students"]]
    family = old["family"]["id"]

    report = await checked(
        client, owner_engine, a, kid("New", admission_no="IMP-1", cls="Grade 5", section="A")
    )
    holding, release = asyncio.Event(), asyncio.Event()
    real = imports._write

    async def held(*args: Any) -> Any:
        summary = await real(*args)
        holding.set()
        await release.wait()
        return summary

    monkeypatch.setattr(imports, "_write", held)
    running = asyncio.create_task(run(client, a, report))
    await asyncio.wait_for(holding.wait(), 20)

    def sibling(**extra: str) -> dict[str, Any]:
        return {"first_name": "Sib", "family_id": family, **extra}

    blocked: list[tuple[str, str, Any]] = [
        (
            "PUT",
            f"/api/v1/attendance/sections/{section_id}",
            {"date": sheet["date"], "records": marks},
        ),
        ("POST", S, {"first_name": "Auto", "guardians": [guardian]}),  # the counter
        ("POST", S, sibling(admission_no="T-1", section_id=section_id)),  # the section
        ("POST", S, sibling(admission_no="T-2", section_id=spare)),  # foreign-key check
        ("POST", S, sibling(admission_no="IMP-1")),  # the unique admission number
        ("PATCH", f"{S}/{old['id']}", {"admission_no": "IMP-1"}),
        ("PUT", f"{S}/{mover['id']}/enrollment", {"section_id": spare}),
        ("PATCH", f"{S}/sections/{spare}", {"name": "C"}),
        ("PUT", f"{S}/sections/{spare}/class-teacher", {"staff_id": None}),
        ("DELETE", f"{S}/sections/{spare}", None),
        ("DELETE", f"{S}/classes/{class_id}", None),
        ("PATCH", f"/api/v1/academic-sessions/{session_id}", {"name": "Renamed"}),
        (
            "POST",  # each challan points at its section
            f"{fees}/challans/generate",
            {"class_id": class_id, "period": sheet["date"][:7], "due_date": sheet["date"]},
        ),
    ]
    try:
        before = await _counts(owner_engine, a)
        for method, path, payload in blocked:
            start = time.perf_counter()
            r = await client.request(method, path, headers=h, json=payload)
            took = time.perf_counter() - start
            assert r.status_code == 503 and took < 4, (method, path, payload, r.text, took)
            assert r.json() == {"detail": "an import is running, try again in a moment"}
            assert r.headers["retry-after"] == "5"

        # what an import does not hold answers as usual
        free: list[tuple[str, str, Any]] = [
            ("PATCH", f"{S}/{old['id']}", {"first_name": "Older"}),
            ("POST", f"{S}/{old['id']}/guardians", {"first_name": "M", "relation": "mother"}),
            ("PATCH", f"{S}/guardians/{old['guardians'][0]['id']}", {"first_name": "Gee"}),
            ("PUT", f"{S}/{mover['id']}/status", {"status": "inactive"}),
            ("PATCH", f"{S}/classes/{class_id}", {"level_order": 6}),
            ("POST", f"{S}/sections", {"class_id": class_id, "name": "D"}),
            ("PATCH", f"/api/v1/branches/{branch}", {"name": "Renamed", "address": "New road"}),
            ("POST", f"/api/v1/academic-sessions/{session_id}/set-current", None),
            ("POST", f"{S}/staff", {"name": "T", "branch_id": branch}),
        ]
        for method, path, payload in free:
            start = time.perf_counter()
            r = await client.request(method, path, headers=h, json=payload)
            assert r.status_code < 300 and time.perf_counter() - start < 2, (method, path, r.text)

        assert await _counts(owner_engine, a) == (
            before[0],
            before[1],
            before[2] + 1,
            before[3] + 1,
            before[4],
        )  # only the added guardian
        unsaved = await client.get(f"/api/v1/attendance/sections/{section_id}", headers=h)
        assert [r["status"] for r in unsaved.json()["students"]] == [
            r["status"] for r in sheet["students"]
        ]
    finally:  # a failed assert must not leave the locks held
        release.set()
    assert (await running).status_code == 200
    now = (await client.get(f"/api/v1/attendance/sections/{section_id}", headers=h)).json()
    everyone = [{"enrollment_id": r["enrollment_id"], "status": "P"} for r in now["students"]]
    blocked[0] = (
        *blocked[0][:2],
        {"date": now["date"], "records": everyone},
    )  # with the new pupils
    for method, path, payload in blocked:
        r = await client.request(method, path, headers=h, json=payload)
        # no longer held: saved, or the form's own answer (number taken, section in use)
        assert r.status_code < 300 or r.status_code == 409, (method, path, r.status_code, r.text)
