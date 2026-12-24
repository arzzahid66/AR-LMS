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
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.fees import pdf_render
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

pytestmark = pytest.mark.anyio

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + (64).to_bytes(4) * 2 + b"\x08\x06" + bytes(7)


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

    def fake(html: str, logo: object = None) -> bytes:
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
    assert words.count(f"Challan no. {challan['challan_no']}") == 3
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

    def missing(html: str, logo: object = None) -> bytes:
        raise pdf_render.PdfUnavailable

    monkeypatch.setattr(pdf_render, "write_pdf", missing)
    r = await client.get(f"{F}/challans/pdf", params=params, headers=f.h)
    assert (r.status_code, r.json()["detail"]) == (503, pdf_render.UNAVAILABLE)


async def test_busy_renderer_says_retry(monkeypatch: pytest.MonkeyPatch) -> None:
    release = threading.Event()

    def slow(html: str, logo: object = None) -> bytes:
        release.wait(5)
        return b"%PDF-fake"

    monkeypatch.setattr(pdf_render, "write_pdf", slow)
    school = Brand("S", None, "#000000", "#ffffff")
    context: dict[str, Any] = {"slips": [], "school": school, "today": None}
    running = [
        asyncio.create_task(pdf_render.render("challan.html", context))
        for _ in range(pdf_render.MAX_QUEUED)
    ]
    await asyncio.sleep(0.05)  # the event loop keeps running while the thread renders
    with pytest.raises(Exception) as busy:
        await pdf_render.render("challan.html", context)
    assert getattr(busy.value, "status_code", None) == 503
    release.set()
    assert await asyncio.gather(*running) == [b"%PDF-fake"] * pdf_render.MAX_QUEUED
    await asyncio.sleep(0)
    assert pdf_render._queued == 0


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
            body = {
                "/logo.png": PNG,
                "/big.png": PNG + bytes(pdf_render.LOGO_MAX_BYTES),
                "/page.png": b"<html>not an image</html>",
                "/bomb.svg": b'<!DOCTYPE svg [<!ENTITY a "aaaa">]><svg>&a;</svg>',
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
    for path in ("/moved.png", "/big.png", "/page.png", "/bomb.svg", "/none.png", "/slow.png"):
        assert await pdf_render.fetch_logo(base, path) is None, path
    assert seen.count("/logo.png") == 1  # the redirect was not followed
    asked = len(seen)
    for refused in (
        None,
        "//evil.example/x.png",
        "http://evil.example/x.png",
        "file:///etc/passwd",
        "/../x.png",
        "/a/%2e%2e/x.png",
        "/api/v1/auth/me",
        "/logo.png?x=1",
    ):
        assert await pdf_render.fetch_logo(base, refused) is None, refused
    assert len(seen) == asked  # refused before any request
    assert await pdf_render.fetch_logo(None, "/logo.png") is None
    assert await pdf_render.fetch_logo("file:///srv", "/logo.png") is None
    assert await pdf_render.fetch_logo("http://127.0.0.1:1", "/logo.png") is None


# ---- real rendering ----


@needs_pango
def test_fetcher_serves_only_bundled_assets() -> None:
    fetcher = pdf_render._fetcher((PNG, "image/png"))
    for url in (*pdf_render.FONTS, pdf_render.LOGO_URL):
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
) -> None:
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
    assert seconds < 30

    r = await client.get(f"{F}/challans/{ids[0]}/pdf", headers=f.h)
    assert r.status_code == 200 and r.content.startswith(b"%PDF-")
