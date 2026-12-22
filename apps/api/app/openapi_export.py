"""Export the OpenAPI schema without a database: `python -m app.openapi_export <path>`.

Importing the app doesn't connect anywhere (the engine is built in the lifespan, which
doesn't run here). Output is sorted and stable so a regenerated file only diffs on real
API changes. Used by `make openapi` -> packages/api-client/openapi.json.
"""

import json
import sys
from pathlib import Path

from app.main import app


def openapi_json() -> str:
    return json.dumps(app.openapi(), indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: python -m app.openapi_export <output.json>")
    out = Path(sys.argv[1])
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(openapi_json(), encoding="utf-8", newline="\n")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
