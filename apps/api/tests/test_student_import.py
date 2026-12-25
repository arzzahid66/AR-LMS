"""M2 student CSV import: check, duplicates, families, the all-or-nothing import, privacy."""

import asyncio
import csv
import io
import logging
import time
from datetime import timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.tokens import create_access_token
from app.modules.students import imports
from app.modules.students.import_check import (
    COLUMNS,
    MAX_BYTES,
    Snapshot,
    check,
    cnic_key,
    parse_file,
    phone_key,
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
    assert (await upload(client, owner_engine, a, big)).status_code == 413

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
        kid("x" * 101, last_name="y" * 101, admission_no="n" * 41, address="a" * 501),
        kid("P", phone="3.0E+10", cnic="123", relation="uncle", roll_no="0"),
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
        ("address", "too_long"),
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
        kid("Ali", cnic="35201-1234567-1"),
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
        "reason": "name_dob",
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
