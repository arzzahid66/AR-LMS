"""CSV downloads that are safe to open in a spreadsheet, shared by the modules that export."""

import csv
import io
import unicodedata
from collections.abc import Iterable, Sequence
from decimal import Decimal

from fastapi import Response

# str = typed by a person, int = a count, Decimal = an exact amount of ours
Cell = str | int | Decimal | None

NO_STORE = {"Cache-Control": "no-store"}


class CsvResponse(Response):
    media_type = "text/csv"


FORMULA_STARTS = "=+-@\uff1d\uff0b\uff0d\uff20"  # and their full-width forms
# categories that show as nothing: spaces, line breaks, controls, format characters
INVISIBLE = {"Zs", "Zl", "Zp", "Cc", "Cf"}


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
