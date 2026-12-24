"""M4 PDF challans: access rules, what gets printed, the logo and URL-fetcher boundary, and real
rendering. The endpoint tests capture the HTML instead of rendering, so they run without Pango;
the rendering tests need it (CI and the API image; FSS_REQUIRE_PDF=1 forbids skipping them)."""

import asyncio
import os
import re
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import HTTPException
from PIL import Image
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.fees import pdf_render, pdf_worker
from app.modules.fees.pdf import School as Brand
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _h, _user
from tests.test_fees_api import (
    TUITION,
    F,
    Fees,
    enable,
    generate,
    pay,
    setup_fees,
)
from tests.test_fees_discounts import ask, challan_of, set_limit
from tests.test_fees_discounts import body as discount

pytestmark = pytest.mark.anyio


def picture(kind: str, side: int) -> bytes:
    out = BytesIO()
    Image.new("L", (side, side)).save(out, kind)
    return out.getvalue()


PNG, JPEG = picture("PNG", 64), picture("JPEG", 64)


def _has_pango() -> bool:
    try:
        import weasyprint  # noqa: F401
    except (ImportError, OSError):
        if os.environ.get("FSS_REQUIRE_PDF") == "1":
            raise
        return False
    return True


needs_pango = pytest.mark.skipif(
    not _has_pango(), reason="WeasyPrint needs Pango, not installed here (runs in CI and Docker)"
)


@pytest.fixture
def printed(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The HTML of each PDF the API would render."""
    pages: list[str] = []

    def fake(lane: object, html: str, logo: object = None, copies: bool = False) -> bytes:
        pages.append(html)
        return b"%PDF-fake"

    monkeypatch.setattr(pdf_render, "write_pdf", fake)
    return pages


def visible(html: str) -> str:
    body = html.split("<body>", 1)[1]
    return " ".join(re.sub(r"<[^>]+>", " ", body).split())


async def _sql(owner: AsyncEngine, school: School, sql: str, **params: object) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(text(sql), params)


# ---- the endpoints ----


async def test_challan_pdf_content_and_headers(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    printed: list[str],
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    student = f.students[0]
    await _sql(
        owner_engine,
        f.school,
        "UPDATE students SET first_name = :n WHERE id = :id",
        n="<img src=file:///etc/passwd> احمد\u202e",
        id=student,
    )
    await _sql(
        owner_engine,
        f.school,
        "UPDATE guardians SET phone = '03001234567', cnic = '35202-1234567-1'",
    )
    await generate(client, f, period=f.month(1))
    await generate(client, f)
    await pay(client, f, student, TUITION + 100_000)  # oldest month first
    listed = await client.get(f"{F}/challans", headers=f.h, params={"period": f.period})
    challan = next(c for c in listed.json()["items"] if c["student_id"] == student)

    r = await client.get(f"{F}/challans/{challan['id']}/pdf", headers=f.h)
    assert r.status_code == 200, r.text
    assert r.content == b"%PDF-fake"
    assert r.headers["content-type"] == "application/pdf"
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["content-disposition"] == (
        f'attachment; filename="challan-{challan["challan_no"]}.pdf"'
    )
    [html] = printed
    words = visible(html)
    for copy in ("Bank copy", "School copy", "Parent copy"):
        assert words.count(copy) == 1
    assert words.count(f"Challan no. {challan['challan_no']}") == 1  # printed three times
    # paid 1,000 of this month's 2,500; nothing earlier is left: the same numbers as the API
    detail = (await client.get(f"{F}/challans/{challan['id']}", headers=f.h)).json()
    assert detail["balance_minor"] == 150_000 and detail["previous_balance_minor"] == 0
    assert "Paid so far Rs 1,000" in words and "Total payable now Rs 1,500" in words
    # escaped, bidi override removed, no guardian details
    assert "<img src=file" not in html and "&lt;img src=file" in html
    assert "\u202e" not in html and "احمد" in html
    assert "03001234567" not in html and "35202" not in html


async def test_void_and_paid_say_so(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    printed: list[str],
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    ids = (await generate(client, f))["challan_ids"]
    listed = (await client.get(f"{F}/challans", headers=f.h)).json()["items"]
    by_student = {c["student_id"]: c["id"] for c in listed}
    assert set(by_student.values()) == set(ids)
    await pay(client, f, f.students[0], TUITION)
    r = await client.post(
        f"{F}/challans/{by_student[f.students[1]]}/void", headers=f.h, json={"reason": "wrong fee"}
    )
    assert r.status_code == 200, r.text

    for student in f.students[:2]:
        r = await client.get(f"{F}/challans/{by_student[student]}/pdf", headers=f.h)
        assert r.status_code == 200, r.text
    paid, void = (visible(h) for h in printed)
    assert "PAID" in paid and "Total payable now Rs 0" in paid
    assert "VOID - DO NOT PAY" in void and "wrong fee" in void
    assert "Total payable" not in void

    # the class file leaves the void one out, one sheet per challan, in roll order
    r = await client.get(
        f"{F}/challans/pdf", headers=f.h, params={"class_id": f.mine_class, "period": f.period}
    )
    assert r.status_code == 200, r.text
    assert r.headers["content-disposition"] == (
        f'attachment; filename="challans-{f.period}-G1.pdf"'
    )
    html = printed[-1]
    assert html.count('class="sheet') == 2
    assert "VOID" not in html
    async with owner_engine.begin() as conn:
        await set_context(conn, f.school.id)
        rows = await conn.execute(text("SELECT id, admission_no FROM students"))
        admission = {str(r.id): r.admission_no for r in rows}
    assert html.index(admission[f.students[0]]) < html.index(admission[f.students[2]])
    assert admission[f.students[1]] not in html


async def test_pdf_figures_equal_the_challan_screen(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    printed: list[str],
) -> None:
    """Discounted, part-paid, with a previous balance, after one earlier month was voided and
    another paid: the live figures, not the ones at issue."""
    f = await setup_fees(client, owner_engine, two_schools[0])
    student = f.students[0]
    await set_limit(client, owner_engine, f, 20)
    await ask(client, f.h, discount(f, student, value=10, first_period=f.month(3)))
    for back in (2, 1, 0):
        await generate(client, f, period=f.month(back))
    voided = await challan_of(client, f, student, f.month(2))
    r = await client.post(
        f"{F}/challans/{voided['id']}/void", headers=f.h, json={"reason": "not owed"}
    )
    assert r.status_code == 200, r.text
    await pay(client, f, student, 225_000 + 50_000)  # last month in full, then part of this one
    await generate(client, f, period=f.month(3))  # issued later, still unpaid

    now = await challan_of(client, f, student, f.period)
    at_issue = sum(p["balance_minor"] for p in now["previous_balances"])
    assert at_issue == 450_000 and now["previous_balance_minor"] == 225_000
    assert (now["total_minor"], now["paid_minor"], now["balance_minor"]) == (
        225_000,
        50_000,
        175_000,
    )
    r = await client.get(f"{F}/challans/{now['id']}/pdf", headers=f.h)
    assert r.status_code == 200, r.text
    words = visible(printed[-1])
    for line in (
        "Tuition Rs 2,500",
        "Discount: Tuition -Rs 250",
        "This month's total Rs 2,250",
        "Paid so far Rs 500",
        "Balance of this month Rs 1,750",
        "Previous balance (earlier months) Rs 2,250",
        "Total payable now Rs 4,000",  # balance + previous, as on the screen
    ):
        assert line in words, line

    r = await client.get(f"{F}/students/{student}/family-slip/pdf", headers=f.h)
    assert r.status_code == 200, r.text
    words = visible(printed[-1])
    assert "Subtotal Rs 4,000" in words and voided["challan_no"] not in words


async def test_family_slip(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    printed: list[str],
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    # the second branch's student joins the family of the first branch's three
    await _sql(
        owner_engine,
        f.school,
        "UPDATE students SET family_id = (SELECT family_id FROM students WHERE id = :a)"
        " WHERE id = :b",
        a=f.students[0],
        b=f.far_student,
    )
    await generate(client, f, period=f.month(1))
    await generate(client, f)
    r = await client.post(
        f"{F}/challans/generate",
        headers=f.h,
        json={**f.body(), "class_id": f.far_class},
    )
    assert r.status_code == 200, r.text
    await pay(client, f, f.students[1], 2 * TUITION)  # this child owes nothing

    url = f"{F}/students/{f.students[0]}/family-slip/pdf"
    r = await client.get(url, headers=f.h)
    assert r.status_code == 200, r.text
    words = visible(printed[-1])
    assert words.count("Subtotal Rs 5,000") == 2
    assert "Subtotal Rs 2,500" in words  # the far branch's child, seen by the admin
    assert "Nothing due." in words
    assert "Family total Rs 12,500" in words

    async with owner_engine.begin() as conn:
        await set_context(conn, f.school.id, TEST_USER_ID)
        clerk = _h(f.school, await _user(conn, "accountant", f.school.branch_ids[0]))
    r = await client.get(url, headers=clerk)
    assert r.status_code == 200, r.text
    assert "Family total Rs 10,000" in visible(printed[-1])  # own branch only
    far = f"{F}/students/{f.far_student}/family-slip/pdf"
    assert (await client.get(far, headers=clerk)).status_code == 404


async def test_family_slip_marks_a_child_who_left_and_still_owes(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    printed: list[str],
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    await generate(client, f)
    await pay(client, f, f.students[2], TUITION)  # paid up, then left: not listed
    for student in f.students[1:]:
        await _sql(
            owner_engine,
            f.school,
            "UPDATE students SET status = 'inactive' WHERE id = :id",
            id=student,
        )
    r = await client.get(f"{F}/students/{f.students[0]}/family-slip/pdf", headers=f.h)
    assert r.status_code == 200, r.text
    words = visible(printed[-1])
    assert words.count("&middot; left") == 1 and words.count("Subtotal Rs 2,500") == 2
    assert "Family total Rs 5,000" in words


async def test_pdf_access_rules(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    printed: list[str],
) -> None:
    a, b = two_schools
    f = await setup_fees(client, owner_engine, a)
    challan = (await generate(client, f))["challan_ids"][0]
    cls = {"class_id": f.mine_class, "period": f.period}
    urls: list[tuple[str, dict[str, str]]] = [
        (f"{F}/challans/{challan}/pdf", {}),
        (f"{F}/challans/pdf", cls),
        (f"{F}/students/{f.students[0]}/family-slip/pdf", {}),
    ]
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        far_clerk = _h(a, await _user(conn, "accountant", a.branch_ids[1]))
        teacher = _h(a, await _user(conn, "teacher"))

    await enable(owner_engine, b)
    for url, params in urls:
        assert (await client.get(url, params=params)).status_code in (401, 404)  # no token
        assert (await client.get(url, params=params, headers=teacher)).status_code == 403
        assert (await client.get(url, params=params, headers=far_clerk)).status_code == 404
        # school B cannot reach school A's rows, with its own or with A's token
        assert (await client.get(url, params=params, headers=_h(b))).status_code == 404
        wrong_host = {**f.h, "Host": b.host}
        assert (await client.get(url, params=params, headers=wrong_host)).status_code == 401
    for params, status in (
        ({**cls, "period": f.month(5)}, 404),
        ({**cls, "class_id": str(uuid4())}, 404),
        ({**cls, "section_id": f.far.section}, 404),
        ({**cls, "period": "2026-13"}, 422),
    ):
        r = await client.get(f"{F}/challans/pdf", params=params, headers=f.h)
        assert r.status_code == status, (params, r.text)
    await enable(owner_engine, a, on=False)
    for url, params in urls:
        assert (await client.get(url, params=params, headers=f.h)).status_code == 403
    assert printed == []


async def test_limits_and_missing_library(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    await generate(client, f)
    params = {"class_id": f.mine_class, "period": f.period}
    monkeypatch.setattr("app.modules.fees.pdf.MAX_CLASS_PAGES", 2)
    r = await client.get(f"{F}/challans/pdf", params=params, headers=f.h)
    assert r.status_code == 422, r.text
    monkeypatch.setattr("app.modules.fees.pdf.MAX_CLASS_PAGES", 100)

    def missing(lane: object, html: str, logo: object = None, copies: bool = False) -> bytes:
        raise pdf_worker.PdfUnavailable

    monkeypatch.setattr(pdf_render, "write_pdf", missing)
    r = await client.get(f"{F}/challans/pdf", params=params, headers=f.h)
    assert (r.status_code, r.json()["detail"]) == (503, pdf_render.UNAVAILABLE)


async def test_one_school_cannot_block_the_others(monkeypatch: pytest.MonkeyPatch) -> None:
    release = threading.Event()

    def fake(lane: pdf_render.Lane, html: str, logo: object = None, copies: bool = False) -> bytes:
        if lane is pdf_render.BULK:
            release.wait(5)
        return b"%PDF-fake"

    monkeypatch.setattr(pdf_render, "write_pdf", fake)
    context: dict[str, Any] = {"slips": [], "school": Brand("S", None, "#000000", "#ffffff")}
    context["today"] = None
    mine, theirs = uuid4(), uuid4()

    async def make(lane: pdf_render.Lane, school: UUID) -> bytes:
        with pdf_render.ticket(lane, school) as held:
            return await pdf_render.render(held, "challan.html", context)

    first = asyncio.create_task(make(pdf_render.BULK, mine))
    await asyncio.sleep(0.05)  # the event loop keeps running while the thread renders
    with pytest.raises(HTTPException) as busy:
        await make(pdf_render.BULK, mine)  # one class print per school
    assert busy.value.status_code == 503
    second = asyncio.create_task(make(pdf_render.BULK, theirs))  # waits its turn
    # class prints are stuck; a single challan of either school is made at once
    for school in (mine, theirs):
        assert await asyncio.wait_for(make(pdf_render.SINGLE, school), 2) == b"%PDF-fake"
    held = [pdf_render.ticket(pdf_render.SINGLE, mine) for _ in range(pdf_render.SINGLE.per_school)]
    for place in held:
        place.__enter__()
    with pytest.raises(HTTPException):
        await make(pdf_render.SINGLE, mine)
    assert await make(pdf_render.SINGLE, theirs) == b"%PDF-fake"
    for place in held:
        place.__exit__(None, None, None)
    assert not first.done() and not second.done()
    # a client that goes away keeps its school's place until the render has really ended
    first.cancel()
    await asyncio.sleep(0.05)
    assert pdf_render.BULK.schools[mine] == 1
    release.set()
    assert await second == b"%PDF-fake"
    await asyncio.sleep(0.05)
    assert pdf_render.BULK.schools.total() == pdf_render.SINGLE.schools.total() == 0


async def test_busy_school_is_refused_before_the_database_work(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
    printed: list[str],
) -> None:
    f = await setup_fees(client, owner_engine, two_schools[0])
    await generate(client, f)

    async def never(*args: object) -> None:
        raise AssertionError("loaded a challan for a refused request")

    monkeypatch.setattr("app.modules.fees.pdf.challan_detail", never)
    with pdf_render.ticket(pdf_render.BULK, f.school.id):
        r = await client.get(
            f"{F}/challans/pdf", params={"class_id": f.mine_class, "period": f.period}, headers=f.h
        )
    assert (r.status_code, r.headers["retry-after"]) == (503, "10")
    assert pdf_render.BULK.schools.total() == 0


def test_a_stuck_render_is_killed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    script = tmp_path / "stuck.py"
    script.write_text("import time\ntime.sleep(60)\n")
    monkeypatch.setattr(pdf_render, "WORKER", script)
    worker = pdf_render.Worker()
    started = time.perf_counter()
    with pytest.raises(pdf_render.RenderFailed):
        worker.render("<p>x</p>", None, False, timeout=1)
    assert time.perf_counter() - started < 10
    assert worker.process is None


# ---- formatting and the logo ----


def test_money_like_the_web_app() -> None:
    assert [pdf_render.rupees(n) for n in (0, 125_000, 125_050, -5_000)] == [
        "Rs 0",
        "Rs 1,250",
        "Rs 1,250.50",
        "-Rs 50",
    ]
    assert pdf_render.clean("a\x00b\u202ec\nd\u200ce") == "abc d\u200ce"


@pytest.fixture
def web() -> Iterator[tuple[str, list[str]]]:
    """A tiny web server standing in for the app that serves logos."""
    seen: list[str] = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            seen.append(self.path)
            if self.path == "/moved.png":
                self.send_response(302)
                self.send_header("Location", "/logo.png")
                self.end_headers()
                return
            if self.path == "/slow.png":
                time.sleep(3)
            if self.path == "/drip.png":  # a header byte now and then, never finishing
                try:
                    for byte in b"HTTP/1.0 200 OK\r\nX-Slow: " + b"a" * 40:
                        self.wfile.write(bytes([byte]))
                        time.sleep(0.2)
                except OSError:
                    pass
                return
            body = {
                "/logo.png": PNG,
                "/big.png": PNG + bytes(pdf_render.LOGO_MAX_BYTES),
                "/page.png": b"<html>not an image</html>",
                "/photo.jpg": JPEG,
                "/wide.png": picture("PNG", 2100),
                "/svg.png": b'<svg xmlns="http://www.w3.org/2000/svg"/>',
                "/slow.png": PNG,
            }.get(self.path)
            self.send_response(200 if body else 404)
            self.end_headers()
            try:
                self.wfile.write(body or b"")
            except OSError:
                pass  # the client gave up

        def log_message(self, *args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}", seen
    server.shutdown()
    server.server_close()


async def test_logo_is_fetched_strictly(web: tuple[str, list[str]]) -> None:
    base, seen = web
    assert await pdf_render.fetch_logo(base, "/logo.png") == (PNG, "image/png")
    assert await pdf_render.fetch_logo(base, "/photo.jpg") == (JPEG, "image/jpeg")
    refused = ("/moved.png", "/big.png", "/page.png", "/wide.png", "/svg.png", "/none.png")
    for path in refused:
        assert await pdf_render.fetch_logo(base, path) is None, path
    assert seen.count("/logo.png") == 1  # the redirect was not followed
    for path in ("/drip.png", "/slow.png"):  # one deadline for headers and body together
        started = time.perf_counter()
        assert await pdf_render.fetch_logo(base, path) is None, path
        assert time.perf_counter() - started < pdf_render.LOGO_DEADLINE + 1
    asked = len(seen)
    for bad in (
        None,
        "//evil.example/x.png",
        "http://evil.example/x.png",
        "file:///etc/passwd",
        "/../x.png",
        "/a/%2e%2e/x.png",
        "/api/v1/auth/me",
        "/logo.png?x=1",
        "/logo.svg",
    ):
        assert await pdf_render.fetch_logo(base, bad) is None, bad
    assert len(seen) == asked  # refused before any request
    assert await pdf_render.fetch_logo(None, "/logo.png") is None
    assert await pdf_render.fetch_logo("file:///srv", "/logo.png") is None
    assert await pdf_render.fetch_logo("http://127.0.0.1:1", "/logo.png") is None


# ---- real rendering ----


@needs_pango
def test_fetcher_serves_only_bundled_assets() -> None:
    fetcher = pdf_worker._fetcher((PNG, "image/png"))
    for url in (*pdf_worker.FONTS, pdf_worker.LOGO_URL):
        assert fetcher.fetch(url).read()
    for url in (
        "file:///etc/passwd",
        "http://169.254.169.254/",
        "https://example.com/x.png",
        "data:text/plain,x",
        "asset:../../core/config.py",
    ):
        with pytest.raises(ValueError):
            fetcher.fetch(url)


@needs_pango
async def test_real_pdfs_for_a_class(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent: list[tuple[str, bool]] = []
    write_pdf = pdf_render.write_pdf

    def spy(lane: pdf_render.Lane, html: str, logo: Any = None, copies: bool = False) -> bytes:
        sent.append((html, copies))
        return write_pdf(lane, html, logo, copies)

    monkeypatch.setattr(pdf_render, "write_pdf", spy)
    f: Fees = await setup_fees(client, owner_engine, two_schools[0])
    async with owner_engine.begin() as conn:
        await set_context(conn, f.school.id, TEST_USER_ID)
        for n in range(4, 61):  # a class of 60
            await conn.execute(
                text(
                    "WITH st AS (INSERT INTO students (branch_id, family_id, admission_no,"
                    " first_name) SELECT branch_id, family_id, :a, :n FROM students"
                    " WHERE id = :like RETURNING id)"
                    " INSERT INTO enrollments (student_id, session_id, section_id, roll_no)"
                    " SELECT st.id, e.session_id, e.section_id, :r FROM st, enrollments e"
                    " WHERE e.student_id = :like"
                ),
                {"a": f"X-{n}", "n": f"Student {n} محمد", "like": f.students[0], "r": n},
            )
    ids = (await generate(client, f))["challan_ids"]
    assert len(ids) == 60

    started = time.perf_counter()
    r = await client.get(
        f"{F}/challans/pdf", headers=f.h, params={"class_id": f.mine_class, "period": f.period}
    )
    seconds = time.perf_counter() - started
    assert r.status_code == 200, r.text
    assert r.content.startswith(b"%PDF-") and len(r.content) < 3_000_000
    print(f"class of 60: {seconds:.1f}s, {len(r.content) // 1024} KiB")  # noqa: T201
    assert seconds < 60  # generous: CI machines vary; measured figures are in the handoff
    html, copies = sent[0]
    pages = pdf_worker.three_up(pdf_worker.layout(html)).pages
    assert copies and len(pages) == 60  # one A4 landscape sheet each, three copies on it
    assert {(round(p.width), round(p.height)) for p in pages} == {(1123, 794)}

    r = await client.get(f"{F}/challans/{ids[0]}/pdf", headers=f.h)
    assert r.status_code == 200 and r.content.startswith(b"%PDF-")
