"""CSV files people open in Excel: formula-safe cells, and CPU work off the event loop."""

import csv
import io
import unicodedata
from collections.abc import Callable, Iterable, Sequence
from decimal import Decimal
from functools import cache

import anyio
from fastapi import Response

# names and amounts must not stay in the browser cache of a shared office PC
NO_STORE = {"Cache-Control": "no-store"}

Cell = str | int | Decimal | None  # str = typed by a person, int = a count, Decimal = rupees

FORMULA_STARTS = "=+-@\uff1d\uff0b\uff0d\uff20"  # and their full-width forms
# categories that show as nothing: spaces, line breaks, controls, format characters
INVISIBLE = {"Zs", "Zl", "Zp", "Cc", "Cf"}


class CsvResponse(Response):
    media_type = "text/csv"


def safe_cell(value: Cell) -> str | int | Decimal:
    """Text that a spreadsheet could run as a formula gets a leading apostrophe. Our own
    numbers are left as numbers."""
    if value is None:
        return ""
    if not isinstance(value, str) or not value or value[0].isalnum():  # most cells
        return value
    seen = next((c for c in value if unicodedata.category(c) not in INVISIBLE), "")
    if unicodedata.category(value[0]) == "Cc" or (seen and seen in FORMULA_STARTS):
        return "'" + value
    return value


def csv_response(
    filename: str, header: Sequence[str], rows: Iterable[Sequence[Cell]]
) -> CsvResponse:
    out = io.StringIO()
    out.write("\ufeff")  # Excel reads Urdu names as UTF-8 only with a BOM
    # every text is quoted, so a ";" cannot start a new cell where Excel splits on it
    writer = csv.writer(out, quoting=csv.QUOTE_NONNUMERIC)
    writer.writerow(header)
    writer.writerows([safe_cell(v) for v in row] for row in rows)
    return CsvResponse(
        out.getvalue(),
        headers={"Content-Disposition": f'attachment; filename="{filename}"', **NO_STORE},
    )


@cache
def _workers() -> anyio.CapacityLimiter:
    return anyio.CapacityLimiter(2)  # more would only compete with the event loop for the GIL


async def off_loop[**P, T](func: Callable[P, T], *args: P.args, **kwargs: P.kwargs) -> T:
    """Run heavy Python in a worker thread, so other requests are still answered."""
    return await anyio.to_thread.run_sync(lambda: func(*args, **kwargs), limiter=_workers())
