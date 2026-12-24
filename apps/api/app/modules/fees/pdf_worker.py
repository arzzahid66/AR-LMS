"""The WeasyPrint side of the PDFs. pdf_render runs this file as a separate process, so that a
render which takes too long can be killed; it imports nothing from the app and gets no secrets.

Protocol, repeated on stdin/stdout: a JSON header line, then the bytes it announces.
Request: {"html": n, "logo": n, "logo_type": str | null, "copies": bool}, the HTML, the logo.
Reply: {"pdf": n} and the PDF, or {"error": "unavailable" | "failed"}.

The URL fetcher serves the bundled fonts and the logo from memory and nothing else.
"""

import json
import sys
import traceback
from pathlib import Path
from typing import Any, BinaryIO

FONTS = {f"asset:{p.stem}": p for p in (Path(__file__).parent / "fonts").glob("*.ttf")}
LOGO_URL = "asset:logo"
OVERLAY_PAGES = 3  # challan.html ends with one page per copy: its name and signature line


class PdfUnavailable(Exception):
    pass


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
    """The laid-out WeasyPrint document."""
    try:
        from weasyprint import HTML
        from weasyprint.text.fonts import FontConfiguration
    except (ImportError, OSError) as exc:  # OSError: Pango is not installed
        raise PdfUnavailable from exc
    fonts = FontConfiguration()
    return HTML(string=html, url_fetcher=_fetcher(logo)).render(font_config=fonts)


def three_up(document: Any) -> Any:
    """Sheets three copies wide: each laid-out copy page is drawn once as a PDF form and placed
    three times (WeasyPrint's Page.paint / Document.copy, plus the form XObjects it uses itself
    for opacity groups), each with that column's name, signature line and cut line. Laying out
    the three copies one by one cost about three times as much."""
    pages, overlays = document.pages[:-OVERLAY_PAGES], document.pages[-OVERLAY_PAGES:]
    overlay_forms: list[str] = []  # drawn once for the whole document

    def form(stream: Any, page: Any, scale: float) -> str:
        group = stream.add_group(0, 0, page.width * scale, page.height * scale)
        page.paint(group, scale)
        return str(group.id)

    class Sheet:
        def __init__(self, copy: Any) -> None:
            self.copy = copy
            self.width, self.height, self.bleed = 3 * copy.width, copy.height, copy.bleed
            self.links: list[Any] = []
            self.anchors: dict[str, Any] = {}
            self.bookmarks: list[Any] = []
            self.forms: dict[None, list[Any]] = {None: []}

        def paint(self, stream: Any, scale: float = 1) -> None:
            if not overlay_forms:
                overlay_forms.extend(form(stream, page, scale) for page in overlays)
            body = form(stream, self.copy, scale)
            width, height = self.copy.width * scale, self.copy.height * scale
            for column, overlay in enumerate(overlay_forms):
                with stream.stacked():
                    stream.transform(e=column * width)
                    stream.draw_x_object(body)
                    stream.draw_x_object(overlay)
                    if column:  # where to cut
                        stream.set_color_rgb(0.47, 0.47, 0.47, stroke=True)
                        stream.set_line_width(0.6)
                        stream.set_dash([3, 3], 0)
                        stream.move_to(0, 0.04 * height)
                        stream.line_to(0, 0.96 * height)
                        stream.stroke()

    return document.copy([Sheet(page) for page in pages])


def make(html: str, logo: tuple[bytes, str] | None, copies: bool) -> bytes:
    document = layout(html, logo)
    pdf: bytes = (three_up(document) if copies else document).write_pdf()
    return pdf


def serve(requests: BinaryIO, replies: BinaryIO) -> None:
    while line := requests.readline():
        head = json.loads(line)
        html = requests.read(head["html"]).decode()
        image = requests.read(head["logo"])
        try:
            pdf = make(html, (image, head["logo_type"]) if image else None, head["copies"])
            reply: dict[str, int | str] = {"pdf": len(pdf)}
            body = pdf
        except PdfUnavailable:
            reply, body = {"error": "unavailable"}, b""
        except Exception:  # reported, and the process stays usable
            traceback.print_exc()
            reply, body = {"error": "failed"}, b""
        replies.write(json.dumps(reply).encode() + b"\n" + body)
        replies.flush()


if __name__ == "__main__":
    out = sys.stdout.buffer
    sys.stdout = sys.stderr  # nothing but replies may reach the pipe
    serve(sys.stdin.buffer, out)
