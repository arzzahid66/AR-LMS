"""M4 fees through the API: setup, generation, collection, reversal, void, scope, module gate."""

import asyncio
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.rbac import grant_role
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import Room, _h, _one, _room, _user

pytestmark = pytest.mark.anyio

F = "/api/v1/fees"
TUITION, EXAM = 250_000, 100_050  # paisa, deliberately not whole rupees


@dataclass(frozen=True)
class Fees:
    school: School
    h: dict[str, str]  # admin
    today: date
    mine: Room  # first branch, 3 students
    far: Room  # second branch, 1 student
    mine_class: str
    far_class: str
    students: list[str]  # ids of `mine`, in roll order
    far_student: str
    tuition: str
    exam: str

    @property
    def period(self) -> str:
        return f"{self.today:%Y-%m}"

    def month(self, back: int) -> str:
        y, m = divmod(self.today.year * 12 + self.today.month - 1 - back, 12)
        return f"{y}-{m + 1:02d}"

    def body(self, period: str | None = None, **extra: Any) -> dict[str, object]:
        return {
            "class_id": self.mine_class,
            "period": period or self.period,
            "due_date": (self.today + timedelta(days=10)).isoformat(),
            **extra,
        }


async def enable(owner: AsyncEngine, school: School, on: bool = True) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text("UPDATE tenant_modules SET enabled = :on WHERE module_key = 'fees'"), {"on": on}
        )


async def setup_fees(client: httpx.AsyncClient, owner: AsyncEngine, school: School) -> Fees:
    await enable(owner, school)
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        today: date = await _one(
            conn,
            "SELECT (now() AT TIME ZONE timezone)::date FROM tenants WHERE id = :t",
            t=school.id,
        )
        await conn.execute(
            text("UPDATE academic_sessions SET starts_on = :s, ends_on = :e WHERE is_current"),
            {"s": today - timedelta(days=200), "e": today + timedelta(days=60)},
        )
        mine = await _room(conn, school.branch_ids[0], "G1", 3)
        far = await _room(conn, school.branch_ids[1], "G2", 1)
        ids: list[str] = []
        classes: list[str] = []
        for room in (mine, far):
            classes.append(
                str(await _one(conn, "SELECT class_id FROM sections WHERE id = :s", s=room.section))
            )
            for enrollment in room.enrollments:
                ids.append(
                    str(
                        await _one(
                            conn,
                            "SELECT student_id FROM enrollments WHERE id = :e",
                            e=enrollment,
                        )
                    )
                )
    h = _h(school)
    heads = []
    for name, frequency in (("Tuition", "monthly"), ("Exam", "annual")):
        r = await client.post(f"{F}/heads", headers=h, json={"name": name, "frequency": frequency})
        assert r.status_code == 201, r.text
        heads.append(r.json()["id"])
    for class_id in classes:
        items = [
            {"fee_head_id": heads[0], "amount_minor": TUITION},
            {"fee_head_id": heads[1], "amount_minor": EXAM},
        ]
        r = await client.put(f"{F}/structures/{class_id}", headers=h, json={"items": items})
        assert r.status_code == 200, r.text
    return Fees(
        school, h, today, mine, far, classes[0], classes[1], ids[:3], ids[3], heads[0], heads[1]
    )


async def generate(client: httpx.AsyncClient, f: Fees, **kw: Any) -> dict[str, Any]:
    r = await client.post(f"{F}/challans/generate", headers=f.h, json=f.body(**kw))
    assert r.status_code == 200, r.text
    return r.json()  # type: ignore[no-any-return]


def pay_body(student: str, amount: int, **kw: object) -> dict[str, object]:
    return {
        "student_id": student,
        "amount_minor": amount,
        "method": "cash",
        "idempotency_key": str(uuid4()),
        **kw,
    }


async def pay(client: httpx.AsyncClient, f: Fees, student: str, amount: int) -> dict[str, Any]:
    r = await client.post(f"{F}/payments", headers=f.h, json=pay_body(student, amount))
    assert r.status_code == 201, r.text
    return r.json()  # type: ignore[no-any-return]


async def history(client: httpx.AsyncClient, f: Fees, student: str) -> dict[str, Any]:
    r = await client.get(f"{F}/students/{student}", headers=f.h)
    assert r.status_code == 200, r.text
    return r.json()  # type: ignore[no-any-return]


async def assert_ledger_adds_up(owner: AsyncEngine, school: School) -> None:
    """R4.6 by hand: total = items, total - allocations = balance within 0..total, and every
    payment equals its allocations."""
    async with owner.begin() as conn:
        await set_context(conn, school.id)
        challans = (
            await conn.execute(
                text(
                    "SELECT ch.total_minor,"
                    " (SELECT sum(amount_minor) FROM fee_challan_items i"
                    "   WHERE i.challan_id = ch.id) AS items,"
                    " (SELECT coalesce(sum(amount_minor), 0) FROM payment_allocations a"
                    "   WHERE a.challan_id = ch.id) AS paid FROM fee_challans ch"
                )
            )
        ).all()
        payments = (
            await conn.execute(
                text(
                    "SELECT p.amount_minor, (SELECT sum(amount_minor) FROM payment_allocations a"
                    " WHERE a.payment_id = p.id) AS allocated FROM payments p"
                )
            )
        ).all()
    assert all(c.items == c.total_minor and 0 <= c.paid <= c.total_minor for c in challans)
    assert all(p.amount_minor == p.allocated for p in payments)


async def test_setup_preview_and_generate(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    preview = await client.post(f"{F}/challans/preview", headers=f.h, json=f.body())
    assert preview.status_code == 200, preview.text
    p = preview.json()
    assert (p["new_count"], p["existing_count"], p["challan_total_minor"]) == (3, 0, TUITION)
    assert p["total_minor"] == 3 * TUITION
    listed = await client.get(f"{F}/challans", headers=f.h)
    assert listed.json()["total"] == 0  # the preview wrote nothing

    one = await generate(client, f, section_id=f.mine.section)
    assert (one["created"], one["skipped_existing"], one["total_minor"]) == (3, 0, 3 * TUITION)
    again = await generate(client, f)
    assert (again["created"], again["skipped_existing"]) == (0, 3)

    # an annual head only when picked
    picked = await generate(client, f, period=f.month(1), extra_head_ids=[f.exam])
    assert picked["total_minor"] == 3 * (TUITION + EXAM)
    for head in (f.tuition, str(uuid4())):
        r = await client.post(
            f"{F}/challans/generate", headers=f.h, json=f.body(extra_head_ids=[head])
        )
        assert r.status_code == 422, r.text
    far_off = await client.post(f"{F}/challans/generate", headers=f.h, json=f.body("2001-01"))
    assert far_off.status_code == 422
    late = f.body()
    late["due_date"] = (f.today - timedelta(days=1)).isoformat()
    assert (await client.post(f"{F}/challans/generate", headers=f.h, json=late)).status_code == 422

    # a later change of the class fee leaves issued challans alone; a head left out stops
    r = await client.put(
        f"{F}/structures/{f.mine_class}",
        headers=f.h,
        json={"items": [{"fee_head_id": f.tuition, "amount_minor": 999}]},
    )
    assert r.json()["items"] == [{"fee_head_id": f.tuition, "amount_minor": 999}]
    page = (await client.get(f"{F}/challans", headers=f.h, params={"period": f.period})).json()
    assert [c["total_minor"] for c in page["items"]] == [TUITION] * 3
    assert (page["total_minor"], page["paid_minor"], page["balance_minor"]) == (
        3 * TUITION,
        0,
        3 * TUITION,
    )
    detail = (await client.get(f"{F}/challans/{page['items'][0]['id']}", headers=f.h)).json()
    assert detail["items"] == [
        {
            "fee_head_id": f.tuition,
            "description": "Tuition",
            "amount_minor": TUITION,
            "adjustment_id": None,
        }
    ]
    assert detail["previous_balance_minor"] == TUITION + EXAM
    assert detail["challan_no"].startswith("CH-") and detail["status"] == "unpaid"
    classes = (await client.get(f"{F}/structures", headers=f.h)).json()
    assert [c["class_id"] for c in classes] == [f.mine_class, f.far_class]
    for amount in (10.5, -1, "100"):
        r = await client.put(
            f"{F}/structures/{f.mine_class}",
            headers=f.h,
            json={"items": [{"fee_head_id": f.tuition, "amount_minor": amount}]},
        )
        assert r.status_code == 422, amount
    dup = await client.post(f"{F}/heads", headers=f.h, json={"name": "tuition"})
    assert dup.status_code == 409
    off = await client.patch(f"{F}/heads/{f.tuition}", headers=f.h, json={"is_active": False})
    assert off.status_code == 200 and not off.json()["is_active"]
    r = await client.post(f"{F}/challans/preview", headers=f.h, json=f.body(f.month(2)))
    assert r.status_code == 409  # nothing left to charge
    await assert_ledger_adds_up(owner_engine, f.school)


async def test_collect_partial_multi_challan_and_retry(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    await generate(client, f, period=f.month(1))
    await generate(client, f)
    student = f.students[0]

    for bad, code in (
        (pay_body(student, 2 * TUITION + 1), 409),  # more than the balance
        (pay_body(student, 0), 422),
        (pay_body(student, -5), 422),
        (pay_body(student, 100, method="bank"), 422),  # no reference
        (pay_body(student, 100, method="card"), 422),
    ):
        r = await client.post(f"{F}/payments", headers=f.h, json=bad)
        assert r.status_code == code, (bad, r.text)

    # part of the oldest month
    first = await pay(client, f, student, 100_001)
    assert [(a["period"], a["amount_minor"]) for a in first["allocations"]] == [
        (f.month(1), 100_001)
    ]
    assert first["receipt_no"] == "RCP-000001" and first["outstanding_minor"] == 399_999
    # the rest of it, then into the current month
    body = pay_body(student, 200_000, method="bank", reference=" TRX-9 ")
    second = await client.post(f"{F}/payments", headers=f.h, json=body)
    assert second.status_code == 201, second.text
    assert [a["amount_minor"] for a in second.json()["allocations"]] == [149_999, 50_001]
    assert second.json()["reference"] == "TRX-9"

    # retry: same receipt, nothing written; a different payment under the same key is refused
    retry = await client.post(f"{F}/payments", headers=f.h, json=body)
    assert retry.status_code == 200 and retry.json()["id"] == second.json()["id"]
    for change in ({"amount_minor": 1}, {"student_id": f.students[1]}, {"reference": "other"}):
        r = await client.post(f"{F}/payments", headers=f.h, json={**body, **change})
        assert r.status_code == 409, (change, r.text)

    got = await history(client, f, student)
    assert len(got["payments"]) == 2 and got["balance_minor"] == 2 * TUITION - 300_001
    assert [(c["period"], c["status"], c["balance_minor"]) for c in got["challans"]] == [
        (f.period, "partial", 199_999),
        (f.month(1), "paid", 0),
    ]
    assert got["earlier_unpaid_minor"] == 0
    assert [p["received_today"] for p in got["payments"]] == [True, True]
    receipt = await client.get(f"{F}/payments/{first['id']}", headers=f.h)
    assert receipt.json()["allocations"][0]["challan_balance_minor"] == 0

    today = (await client.get(f"{F}/collections/today", headers=f.h)).json()
    assert (today["cash_minor"], today["bank_minor"], today["payment_count"]) == (
        100_001,
        200_000,
        2,
    )
    for q in ("G1-1", "ch-000001", got["admission_no"]):
        found = (await client.get(f"{F}/students", headers=f.h, params={"q": q})).json()
        assert found, q
    by_status = await client.get(f"{F}/challans", headers=f.h, params={"status": "partial"})
    assert by_status.json()["total"] == 1
    await assert_ledger_adds_up(owner_engine, f.school)


async def test_reversal_and_void(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    await generate(client, f)
    student = f.students[0]
    payment = await pay(client, f, student, 70_000)
    challan = payment["allocations"][0]["challan_id"]

    paid_void = await client.post(
        f"{F}/challans/{challan}/void", headers=f.h, json={"reason": "wrong"}
    )
    assert paid_void.status_code == 409
    url = f"{F}/payments/{payment['id']}/reverse"
    for reason in ("", "   "):
        r = await client.post(url, headers=f.h, json={"reason": reason})
        assert r.status_code == 422
    done = await client.post(url, headers=f.h, json={"reason": "typed the wrong amount"})
    assert done.status_code == 201, done.text
    entry = done.json()
    assert entry["amount_minor"] == -70_000 and entry["reverses_payment_id"] == payment["id"]
    assert entry["reason"] == "typed the wrong amount" and entry["outstanding_minor"] == TUITION
    assert [a["amount_minor"] for a in entry["allocations"]] == [-70_000]
    assert not entry["can_reverse"]

    again = await client.post(url, headers=f.h, json={"reason": "twice"})
    assert again.status_code == 409
    of_entry = await client.post(
        f"{F}/payments/{entry['id']}/reverse", headers=f.h, json={"reason": "undo"}
    )
    assert of_entry.status_code == 409

    got = await history(client, f, student)
    assert [p["amount_minor"] for p in got["payments"]] == [-70_000, 70_000]  # both visible
    assert got["payments"][1]["reversed_by_receipt_no"] == entry["receipt_no"]
    assert got["challans"][0]["status"] == "unpaid"
    today = (await client.get(f"{F}/collections/today", headers=f.h)).json()
    assert (today["total_minor"], today["payment_count"], today["reversal_count"]) == (0, 1, 1)

    voided = await client.post(
        f"{F}/challans/{challan}/void", headers=f.h, json={"reason": "wrong student"}
    )
    assert voided.status_code == 200, voided.text
    v = voided.json()
    assert (v["status"], v["balance_minor"], v["void_reason"]) == ("void", 0, "wrong student")
    assert len(v["payments"]) == 2 and v["total_minor"] == TUITION
    twice = await client.post(f"{F}/challans/{challan}/void", headers=f.h, json={"reason": "x"})
    assert twice.status_code == 409
    assert (await history(client, f, student))["balance_minor"] == 0
    refused = await client.post(f"{F}/payments", headers=f.h, json=pay_body(student, 1))
    assert refused.status_code == 409
    # a new one may now be issued for the month
    assert (await generate(client, f))["created"] == 1
    assert (await history(client, f, student))["balance_minor"] == TUITION
    await assert_ledger_adds_up(owner_engine, f.school)


async def test_parallel_collection_generation_and_reversal(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    runs = await asyncio.gather(
        *(client.post(f"{F}/challans/generate", headers=f.h, json=f.body()) for _ in range(4))
    )
    assert [r.status_code for r in runs] == [200] * 4, [r.text for r in runs]
    assert sorted(r.json()["created"] for r in runs) == [0, 0, 0, 3]

    # six cashiers take the full amount at once: one wins
    student = f.students[0]
    results = await asyncio.gather(
        *(
            client.post(f"{F}/payments", headers=f.h, json=pay_body(student, TUITION))
            for _ in range(6)
        )
    )
    assert sorted(r.status_code for r in results) == [201] + [409] * 5
    # the same request six times at once: one payment, one receipt
    body = pay_body(f.students[1], 40_000)
    repeats = await asyncio.gather(
        *(client.post(f"{F}/payments", headers=f.h, json=body) for _ in range(6))
    )
    assert sorted(r.status_code for r in repeats) == [200] * 5 + [201], [r.text for r in repeats]
    assert len({r.json()["receipt_no"] for r in repeats}) == 1
    # parallel parts never add up past the balance
    parts = await asyncio.gather(
        *(
            client.post(f"{F}/payments", headers=f.h, json=pay_body(f.students[2], 100_000))
            for _ in range(5)
        )
    )
    assert sorted(r.status_code for r in parts) == [201, 201, 409, 409, 409]

    winner = next(r.json() for r in results if r.status_code == 201)
    undo = await asyncio.gather(
        *(
            client.post(
                f"{F}/payments/{winner['id']}/reverse", headers=f.h, json={"reason": "double"}
            )
            for _ in range(4)
        )
    )
    assert sorted(r.status_code for r in undo) == [201, 409, 409, 409]
    await assert_ledger_adds_up(owner_engine, f.school)


async def test_nul_characters_are_422(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    await generate(client, f)
    payment = await pay(client, f, f.students[0], 100)
    challan = payment["allocations"][0]["challan_id"]
    bad = "a\x00b"
    for r in (
        await client.post(
            f"{F}/payments/{payment['id']}/reverse", headers=f.h, json={"reason": bad}
        ),
        await client.post(f"{F}/challans/{challan}/void", headers=f.h, json={"reason": bad}),
        await client.post(
            f"{F}/payments",
            headers=f.h,
            json=pay_body(f.students[0], 1, method="bank", reference=bad),
        ),
        await client.get(f"{F}/challans", headers=f.h, params={"q": bad}),
        await client.get(f"{F}/students", headers=f.h, params={"q": bad}),
        await client.post(f"{F}/heads", headers=f.h, json={"name": bad}),
        await client.patch(f"{F}/heads/{f.tuition}", headers=f.h, json={"name": bad}),
    ):
        assert r.status_code == 422, (r.request.url, r.text)


async def test_defaulters(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    for back in (2, 1):
        await generate(client, f, period=f.month(back))
    await pay(client, f, f.students[0], 2 * TUITION)
    await pay(client, f, f.students[1], TUITION + 1)
    empty = (await client.get(f"{F}/defaulters", headers=f.h)).json()
    assert empty["count"] == 0  # nothing is past its due date yet

    # only the owner role can move a due date (the app may not touch an issued challan)
    async with owner_engine.begin() as conn:
        await set_context(conn, f.school.id, TEST_USER_ID)
        await conn.execute(text("ALTER TABLE fee_challans DISABLE TRIGGER fee_challan_guard"))
        await conn.execute(
            text("UPDATE fee_challans SET issue_date = :d, due_date = :d"),
            {"d": f.today - timedelta(days=1)},
        )
        await conn.execute(text("ALTER TABLE fee_challans ENABLE TRIGGER fee_challan_guard"))
        await conn.execute(
            text(
                "INSERT INTO guardians (family_id, first_name, relation, phone)"
                " SELECT family_id, 'Aslam', 'father', '0300-1234567' FROM students"
                " WHERE id = :s"
            ),
            {"s": f.students[2]},
        )
        await conn.execute(
            text(
                "INSERT INTO student_guardians (student_id, guardian_id)"
                " SELECT :s, id FROM guardians"
            ),
            {"s": f.students[2]},
        )
        accountant = _h(f.school, await _user(conn, "accountant"))
        viewers = []
        for key, grants in (("viewer", ["fees.view", "students.view"]), ("bare", ["fees.view"])):
            role = await _one(
                conn, "INSERT INTO roles (key, name) VALUES (:k, :k) RETURNING id", k=key
            )
            for grant in grants:
                await conn.execute(
                    text("INSERT INTO role_permissions (role_id, permission_key) VALUES (:r, :p)"),
                    {"r": role, "p": grant},
                )
            viewers.append(_h(f.school, await _user(conn, key)))
        # fees.manage in the other branch only: no full number here
        elsewhere_id = await _user(conn, "viewer")
        await grant_role(conn, elsewhere_id, "accountant", f.school.branch_ids[1])
        viewers.append(_h(f.school, elsewhere_id))

    got = (await client.get(f"{F}/defaulters", headers=f.h)).json()
    assert [(d["student_id"], d["months"], d["overdue_minor"]) for d in got["items"]] == [
        (f.students[2], 2, 2 * TUITION),
        (f.students[1], 1, TUITION - 1),
    ]
    assert got["total_overdue_minor"] == 3 * TUITION - 1 and got["count"] == 2
    assert got["items"][0]["guardian_phone"] == "0300-1234567"
    caller = (await client.get(f"{F}/defaulters", headers=accountant)).json()
    assert caller["items"][0]["guardian_phone"] == "0300-1234567"  # fees.manage
    record = await client.get(f"{F}/students/{f.students[2]}", headers=accountant)
    assert "1234" not in record.json()["guardian_phone"]  # only the defaulters list
    viewer, bare, elsewhere = [
        (await client.get(f"{F}/defaulters", headers=h)).json()["items"][0]["guardian_phone"]
        for h in viewers
    ]
    for masked in (viewer, elsewhere):
        assert masked.endswith("567") and "1234" not in masked
    assert bare is None
    none = await client.get(f"{F}/defaulters", headers=f.h, params={"class_id": f.far_class})
    assert none.json()["count"] == 0
    overdue = await client.get(f"{F}/challans", headers=f.h, params={"overdue": True})
    assert overdue.json()["total"] == 3


async def test_permissions_branch_scope_other_school_and_module(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    f = await setup_fees(client, owner_engine, a)
    await generate(client, f)
    far = await client.post(
        f"{F}/challans/generate", headers=f.h, json={**f.body(), "class_id": f.far_class}
    )
    assert far.json()["created"] == 1
    payment = await pay(client, f, f.far_student, 100)
    challan = payment["allocations"][0]["challan_id"]
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        clerk = _h(a, await _user(conn, "accountant", a.branch_ids[0]))
        accountant = _h(a, await _user(conn, "accountant"))
        principal = _h(a, await _user(conn, "principal", a.branch_ids[0]))
        teacher = _h(a, await _user(conn, "teacher"))

    async def codes(headers: dict[str, str]) -> list[int]:
        """Everything that reaches the second branch's student, class or payment."""
        return [
            (await client.get(f"{F}/students/{f.far_student}", headers=headers)).status_code,
            (await client.get(f"{F}/challans/{challan}", headers=headers)).status_code,
            (await client.get(f"{F}/payments/{payment['id']}", headers=headers)).status_code,
            (
                await client.post(f"{F}/payments", headers=headers, json=pay_body(f.far_student, 1))
            ).status_code,
            (
                await client.post(
                    f"{F}/challans/generate",
                    headers=headers,
                    json={**f.body(), "class_id": f.far_class},
                )
            ).status_code,
            (
                await client.put(
                    f"{F}/structures/{f.far_class}", headers=headers, json={"items": []}
                )
            ).status_code,
            (
                await client.post(
                    f"{F}/payments/{payment['id']}/reverse",
                    headers=headers,
                    json={"reason": "r"},
                )
            ).status_code,
            (
                await client.post(
                    f"{F}/challans/{challan}/void", headers=headers, json={"reason": "r"}
                )
            ).status_code,
        ]

    assert await codes(clerk) == [404, 404, 404, 404, 404, 404, 403, 403]
    assert await codes(principal) == [404] * 8
    assert await codes(teacher) == [403] * 8
    for path in ("challans", "students?q=G2", "structures"):
        rows = (await client.get(f"{F}/{path}", headers=clerk)).json()
        assert f.far_class not in str(rows) and f.far_student not in str(rows), path
    # the accountant who takes money cannot undo it
    for url in (f"{F}/payments/{payment['id']}/reverse", f"{F}/challans/{challan}/void"):
        r = await client.post(url, headers=accountant, json={"reason": "r"})
        assert r.status_code == 403, url
    seen = (await client.get(f"{F}/payments/{payment['id']}", headers=accountant)).json()
    assert not seen["can_reverse"]
    # school-wide setup needs an all-branches assignment
    for headers, expected in ((clerk, 403), (accountant, 201)):
        r = await client.post(f"{F}/heads", headers=headers, json={"name": "Lab"})
        assert r.status_code == expected

    # school B, module on: nothing of school A by id
    await enable(owner_engine, b)
    g = await setup_fees(client, owner_engine, b)
    assert await codes(g.h) == [404] * 8
    r = await client.post(f"{F}/challans/generate", headers=g.h, json=f.body())
    assert r.status_code == 404
    r = await client.put(
        f"{F}/structures/{g.mine_class}",
        headers=g.h,
        json={"items": [{"fee_head_id": f.tuition, "amount_minor": 1}]},
    )
    assert r.status_code == 404
    # the same request key in another school is a different payment
    await generate(client, g)
    body = pay_body(g.students[0], 5, idempotency_key=str(UUID(int=7)))
    assert (await client.post(f"{F}/payments", headers=g.h, json=body)).status_code == 201
    body = pay_body(f.students[0], 5, idempotency_key=str(UUID(int=7)))
    assert (await client.post(f"{F}/payments", headers=f.h, json=body)).status_code == 201

    await enable(owner_engine, a, False)
    for r in (
        await client.get(f"{F}/heads", headers=f.h),
        await client.get(f"{F}/challans", headers=f.h),
        await client.get(f"{F}/students/{f.students[0]}", headers=f.h),
        await client.get(f"{F}/defaulters", headers=f.h),
        await client.get(f"{F}/collections/today", headers=f.h),
        await client.post(f"{F}/payments", headers=f.h, json=pay_body(f.students[0], 1)),
        await client.post(f"{F}/challans/generate", headers=f.h, json=f.body()),
        await client.post(
            f"{F}/payments/{payment['id']}/reverse", headers=f.h, json={"reason": "r"}
        ),
    ):
        assert r.status_code == 403, r.request.url


async def test_search_says_when_there_are_more_than_20(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])

    async def add(numbers: range) -> None:
        async with owner_engine.begin() as conn:
            await set_context(conn, f.school.id, TEST_USER_ID)
            for n in numbers:
                await conn.execute(
                    text(
                        "INSERT INTO students (branch_id, admission_no, family_id, first_name)"
                        " SELECT :b, :no, id, 'Zed' FROM families LIMIT 1"
                    ),
                    {"b": f.school.branch_ids[0], "no": f"Z-{n:02d}"},
                )

    async def search() -> list[dict[str, Any]]:
        r = await client.get(f"{F}/students", headers=f.h, params={"q": "Zed"})
        assert r.status_code == 200, r.text
        return list(r.json())

    await add(range(20))
    assert [x["more_matches"] for x in await search()] == [False] * 20
    await add(range(20, 21))
    assert [x["more_matches"] for x in await search()] == [True] * 20
