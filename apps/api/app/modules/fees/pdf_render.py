"""HTML to PDF for challans and the family slip (WeasyPrint 70).

Rendering is a security boundary:
- every value goes through Jinja autoescaping, with control and bidi-override characters removed;
- WeasyPrint gets only the bundled fonts and the already-downloaded logo (see pdf_worker);
- the logo is downloaded here, only from LOGO_BASE_URL, without redirects, PNG or JPEG only, with
  size and pixel caps and one deadline for the whole download; a failure just means no logo;
- WeasyPrint runs in separate worker processes, which are killed when a render takes too long.

WeasyPrint needs Pango. Where it is missing (Windows host) the API still starts and these
endpoints answer 503.

Each API process has three lanes (class prints; single challans and family slips; parents) with
their own workers. A school may only have a few renders running or waiting in a lane, so one
school cannot keep the others waiting or fill the queue.
"""

import asyncio
import json
import logging
import os
import re
import ssl
import subprocess
import sys
import threading
import unicodedata
from collections import Counter
from collections.abc import Iterator, Mapping
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import contextmanager
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import HTTPException
from jinja2 import Environment, FileSystemLoader, StrictUndefined
from markupsafe import Markup
from PIL import Image

from app.modules.fees.pdf_worker import LOGO_URL, PdfUnavailable

logger = logging.getLogger("app")

HERE = Path(__file__).parent
WORKER = HERE / "pdf_worker.py"

LOGO_MAX_BYTES = 512 * 1024
LOGO_MAX_PIXELS = 4_000_000  # a small file must not decode into a huge bitmap
LOGO_DEADLINE = 2.0  # seconds, connect and read together
LOGO_PATH = re.compile(r"/[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*\.(png|jpe?g)", re.IGNORECASE)

UNAVAILABLE = "PDF is not available on this server"
BUSY = "too many PDFs are being made; try again in a moment"
FAILED = "the PDF could not be made"

MONTHS = (
    "January February March April May June July August September October November December"
).split()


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


async def _download(base: str, path: str) -> bytes | None:
    """A plain HTTP/1.0 GET: redirects are not followed, and cancelling closes the socket."""
    url = urlsplit(base)
    if url.scheme not in ("http", "https") or not url.hostname:
        logger.warning("LOGO_BASE_URL is not an http(s) origin; PDFs have no logo")
        return None
    secure = url.scheme == "https"
    reader, writer = await asyncio.open_connection(
        url.hostname,
        url.port or (443 if secure else 80),
        ssl=ssl.create_default_context() if secure else None,
    )
    try:
        writer.write(f"GET {path} HTTP/1.0\r\nHost: {url.netloc}\r\n\r\n".encode("ascii"))
        data = bytearray()
        while chunk := await reader.read(65536):
            data += chunk
            if len(data) > LOGO_MAX_BYTES + 16384:  # body cap plus room for the headers
                return None
    finally:
        writer.close()
    head, _, body = bytes(data).partition(b"\r\n\r\n")
    status = head.split(None, 2)[1:2]
    return body if status == [b"200"] and len(body) <= LOGO_MAX_BYTES else None


def image_type(body: bytes) -> str | None:
    """PNG or JPEG by content, not by name. No SVG: a small one can keep the renderer busy
    without end."""
    try:
        with Image.open(BytesIO(body), formats=("PNG", "JPEG")) as image:  # reads the header
            width, height, kind = image.width, image.height, image.format
    except Exception:  # anything Pillow cannot read is simply not a logo
        return None
    return f"image/{str(kind).lower()}" if width * height <= LOGO_MAX_PIXELS else None


async def fetch_logo(base: str | None, path: str | None) -> tuple[bytes, str] | None:
    """(bytes, content type), or None: a missing or slow logo never blocks the PDF."""
    if not base or not path or ".." in path or not LOGO_PATH.fullmatch(path):
        return None
    try:
        async with asyncio.timeout(LOGO_DEADLINE):
            body = await _download(base, path)
    except (OSError, ValueError):  # TimeoutError is an OSError
        logger.warning("school logo could not be fetched")
        return None
    kind = image_type(body) if body else None
    return (body, kind) if body and kind else None


# ---- worker processes ----


class RenderFailed(Exception):
    pass


class Worker:
    """One pdf_worker process, started on first use. Not thread safe: one per render thread."""

    def __init__(self) -> None:
        self.process: subprocess.Popen[bytes] | None = None

    def close(self) -> None:
        if self.process:
            self.process.kill()
            self.process.wait()
            self.process = None

    def render(
        self, html: str, logo: tuple[bytes, str] | None, copies: bool, timeout: float
    ) -> bytes:
        """Blocking. Kills the process when the reply takes longer than `timeout` seconds."""
        if self.process is None or self.process.poll() is not None:
            # no secrets for the renderer: only what Python and fontconfig need
            keep = ("PATH", "HOME", "SYSTEMROOT", "TEMP", "TMPDIR")
            self.process = subprocess.Popen(  # noqa: S603 (fixed command)
                [sys.executable, "-I", str(WORKER)],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                env={k: os.environ[k] for k in keep if k in os.environ},
            )
        process = self.process
        assert process.stdin and process.stdout  # noqa: S101 (pipes were asked for)
        source, image = html.encode(), logo[0] if logo else b""
        head = {
            "html": len(source),
            "logo": len(image),
            "logo_type": logo[1] if logo else None,
            "copies": copies,
        }
        killer = threading.Timer(timeout, process.kill)
        killer.start()
        try:
            process.stdin.write(json.dumps(head).encode() + b"\n" + source + image)
            process.stdin.flush()
            reply = json.loads(process.stdout.readline())
            body = process.stdout.read(reply.get("pdf", 0))
        except (OSError, ValueError) as exc:  # killed, or died on its own
            self.close()
            raise RenderFailed("the worker stopped or took too long") from exc
        finally:
            killer.cancel()
        if reply.get("error") == "unavailable":
            raise PdfUnavailable
        if "error" in reply or len(body) != reply["pdf"]:
            self.close()
            raise RenderFailed("the worker could not make the PDF")
        return body


# ---- lanes and tickets ----


class Lane:
    """Render threads, each with its own worker process, and who may use them."""

    def __init__(
        self, name: str, *, workers: int, per_school: int, limit: int, timeout: float, keep: bool
    ) -> None:
        self.executor = ThreadPoolExecutor(max_workers=workers, thread_name_prefix=name)
        self.per_school, self.limit, self.timeout = per_school, limit, timeout
        self.keep = keep  # False: end the worker after each job, giving its memory back
        self.schools: Counter[UUID] = Counter()  # running or waiting, per school
        self.local = threading.local()


SINGLE = Lane("pdf", workers=2, per_school=3, limit=16, timeout=20, keep=True)
BULK = Lane("pdf-class", workers=1, per_school=1, limit=6, timeout=90, keep=False)
# Parents have their own lane, so they never take the office's places or render threads.
PARENT = Lane("pdf-parent", workers=1, per_school=2, limit=8, timeout=20, keep=True)


class Ticket:
    """One school's place in a lane, taken before any expensive work."""

    def __init__(self, lane: Lane, school: UUID) -> None:
        if lane.schools[school] >= lane.per_school or lane.schools.total() >= lane.limit:
            raise HTTPException(status_code=503, detail=BUSY, headers={"Retry-After": "10"})
        lane.schools[school] += 1
        self.lane, self.school = lane, school
        self.job: Future[bytes] | None = None

    def release(self) -> None:
        self.lane.schools[self.school] -= 1


@contextmanager
def ticket(lane: Lane, school: UUID) -> Iterator[Ticket]:
    """503 when the school, or the lane, has enough already. A render still running when the
    request goes away keeps its place until the thread is done."""
    held = Ticket(lane, school)
    try:
        yield held
    finally:
        if held.job is None or held.job.done():
            held.release()
        else:
            loop = asyncio.get_running_loop()
            held.job.add_done_callback(lambda _: loop.call_soon_threadsafe(held.release))


# ---- rendering ----


def write_pdf(
    lane: Lane, html: str, logo: tuple[bytes, str] | None = None, copies: bool = False
) -> bytes:
    """Blocking, on one of the lane's threads. `copies`: the challan's three-up sheets."""
    worker: Worker | None = getattr(lane.local, "worker", None)
    if worker is None:
        worker = lane.local.worker = Worker()
    try:
        return worker.render(html, logo, copies, lane.timeout)
    finally:
        if not lane.keep:
            worker.close()


def _make(
    lane: Lane, template: str, context: Mapping[str, Any], logo: tuple[bytes, str] | None
) -> bytes:
    html = _environment().get_template(template).render(**context, logo=LOGO_URL if logo else None)
    return write_pdf(lane, html, logo, template == "challan.html")


async def render(
    held: Ticket,
    template: str,
    context: Mapping[str, Any],
    logo: tuple[bytes, str] | None = None,
) -> bytes:
    held.job = held.lane.executor.submit(_make, held.lane, template, context, logo)
    try:
        return await asyncio.wrap_future(held.job)
    except PdfUnavailable as exc:
        logger.error("WeasyPrint or its system libraries are missing")
        raise HTTPException(status_code=503, detail=UNAVAILABLE) from exc
    except RenderFailed as exc:
        logger.error("PDF render failed: %s", exc)
        raise HTTPException(status_code=503, detail=FAILED) from exc
