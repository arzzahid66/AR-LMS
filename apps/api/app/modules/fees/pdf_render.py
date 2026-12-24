"""HTML to PDF for challans and the family slip (WeasyPrint 70).

Rendering is a security boundary:
- every value goes through Jinja autoescaping, with control and bidi-override characters removed;
- the URL fetcher serves the bundled fonts and the already-downloaded logo from memory and
  nothing else: no file, data or network URL reaches WeasyPrint's own fetcher;
- the logo is downloaded here, only from LOGO_BASE_URL, without redirects, with a size cap and a
  deadline, and a failure just means a PDF without a logo.

WeasyPrint needs Pango, so it is imported on first use: the API also starts where it is missing
(Windows host) and these endpoints answer 503. It is CPU-bound and renders on one worker thread
per process; a short queue is allowed, more requests are told to retry.
"""

import asyncio
import http.client
import logging
import re
import time
import unicodedata
from collections.abc import Mapping
from concurrent.futures import Future, ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from fastapi import HTTPException
from jinja2 import Environment, FileSystemLoader, StrictUndefined
from markupsafe import Markup

logger = logging.getLogger("app")

HERE = Path(__file__).parent
FONT_DIR = HERE / "fonts"
FONTS = {f"asset:{p.stem}": p for p in FONT_DIR.glob("*.ttf")}
LOGO_URL = "asset:logo"

LOGO_MAX_BYTES = 512 * 1024
LOGO_DEADLINE = 2.0  # seconds, connect and read together
LOGO_PATH = re.compile(r"/[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*\.(png|jpe?g|svg)", re.IGNORECASE)

MAX_QUEUED = 4  # renders running or waiting in this process
UNAVAILABLE = "PDF is not available on this server"
BUSY = "too many PDFs are being made; try again in a moment"

MONTHS = (
    "January February March April May June July August September October November December"
).split()

_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="pdf")
_queued = 0


class PdfUnavailable(Exception):
    pass


# ---- formatting (same output as the web app) ----


def rupees(minor: int) -> str:
    whole, paisa = divmod(abs(minor), 100)
    return f"{'-' if minor < 0 else ''}Rs {whole:,}" + (f".{paisa:02d}" if paisa else "")


def month_name(period: str) -> str:
    year, month = period.split("-")
    return f"{MONTHS[int(month) - 1]} {year}"


def day(value: Any) -> str:
    return f"{value.day} {MONTHS[value.month - 1][:3]} {value.year}"


def clean(value: Any) -> Any:
    """Drop control and invisible formatting characters (e.g. bidi overrides, which could make
    an amount or name read differently). The Urdu joiners ZWNJ / ZWJ stay."""
    if not isinstance(value, str) or isinstance(value, Markup):
        return value
    return "".join(
        " " if c in "\r\n\t" else c
        for c in value
        if c in "\r\n\t\u200c\u200d" or unicodedata.category(c) not in ("Cc", "Cf", "Cs")
    )


@lru_cache
def _environment() -> Environment:
    env = Environment(
        loader=FileSystemLoader(HERE / "templates"),
        autoescape=True,
        undefined=StrictUndefined,
        finalize=clean,
        trim_blocks=True,
        lstrip_blocks=True,
    )
    env.filters.update(rupees=rupees, month=month_name, day=day)
    return env


# ---- logo ----


def _download(base: str, path: str) -> bytes | None:
    url = urlsplit(base)
    if url.scheme not in ("http", "https") or not url.hostname:
        logger.warning("LOGO_BASE_URL is not an http(s) origin; PDFs have no logo")
        return None
    deadline = time.monotonic() + LOGO_DEADLINE
    kind = http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
    conn = kind(url.hostname, url.port, timeout=LOGO_DEADLINE)
    try:
        conn.request("GET", path)  # http.client never follows redirects
        response = conn.getresponse()
        if response.status != 200:
            return None
        body = bytearray()
        while chunk := response.read1(65536):
            body += chunk
            if len(body) > LOGO_MAX_BYTES or time.monotonic() > deadline:
                return None
        return bytes(body)
    finally:
        conn.close()


def image_type(body: bytes) -> str | None:
    """By content, not by name. An SVG with a DTD (entity expansion) is refused."""
    if body.startswith(b"\x89PNG\r\n\x1a\n"):
        # IHDR width and height: a small file must not decode into a huge bitmap
        side = max(int.from_bytes(body[16:20]), int.from_bytes(body[20:24]))
        return "image/png" if side <= 4096 else None
    if body.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"  # Pillow refuses decompression bombs itself
    lowered = body.lower()
    if lowered.lstrip(b"\xef\xbb\xbf \r\n\t").startswith(b"<") and b"<svg" in lowered:
        return None if b"<!doctype" in lowered or b"<!entity" in lowered else "image/svg+xml"
    return None


async def fetch_logo(base: str | None, path: str | None) -> tuple[bytes, str] | None:
    """(bytes, content type), or None: a missing or slow logo never blocks the PDF."""
    if not base or not path or ".." in path or not LOGO_PATH.fullmatch(path):
        return None
    try:
        body = await asyncio.wait_for(asyncio.to_thread(_download, base, path), LOGO_DEADLINE)
    except (OSError, ValueError, http.client.HTTPException):  # TimeoutError is an OSError
        logger.warning("school logo could not be fetched")
        return None
    kind = image_type(body) if body else None
    return (body, kind) if body and kind else None


# ---- rendering ----


def _fetcher(logo: tuple[bytes, str] | None) -> Any:
    from weasyprint.urls import URLFetcher, URLFetcherResponse

    class AssetsOnly(URLFetcher):  # type: ignore[misc]
        def fetch(self, url: str, headers: Any = None) -> Any:
            if url in FONTS:
                return URLFetcherResponse(
                    url, FONTS[url].read_bytes(), {"Content-Type": "font/ttf"}
                )
            if url == LOGO_URL and logo:
                return URLFetcherResponse(url, logo[0], {"Content-Type": logo[1]})
            raise ValueError("only bundled assets may be loaded")

    # belt and braces: even the parent class could only open the "asset" scheme
    return AssetsOnly(allowed_protocols=("asset",), allow_redirects=False)


def layout(html: str, logo: tuple[bytes, str] | None = None) -> Any:
    """The laid-out WeasyPrint document. Blocking."""
    try:
        from weasyprint import HTML
        from weasyprint.text.fonts import FontConfiguration
    except (ImportError, OSError) as exc:  # OSError: Pango is not installed
        raise PdfUnavailable from exc
    fonts = FontConfiguration()
    return HTML(string=html, url_fetcher=_fetcher(logo)).render(font_config=fonts)


def write_pdf(html: str, logo: tuple[bytes, str] | None = None) -> bytes:
    """Blocking. Call through render()."""
    pdf: bytes = layout(html, logo).write_pdf()
    return pdf


def _make(template: str, context: Mapping[str, Any], logo: tuple[bytes, str] | None) -> bytes:
    html = _environment().get_template(template).render(**context, logo=LOGO_URL if logo else None)
    return write_pdf(html, logo)


def _done(_: "Future[bytes]") -> None:
    global _queued
    _queued -= 1


async def render(
    template: str, context: Mapping[str, Any], logo: tuple[bytes, str] | None = None
) -> bytes:
    global _queued
    if _queued >= MAX_QUEUED:
        raise HTTPException(status_code=503, detail=BUSY, headers={"Retry-After": "10"})
    _queued += 1
    future = _executor.submit(_make, template, context, logo)
    loop = asyncio.get_running_loop()
    # counted down when the thread finishes, not when a client gives up waiting
    future.add_done_callback(lambda f: loop.call_soon_threadsafe(_done, f))
    try:
        return await asyncio.wrap_future(future)
    except PdfUnavailable as exc:
        logger.error("WeasyPrint or its system libraries are missing")
        raise HTTPException(status_code=503, detail=UNAVAILABLE) from exc
