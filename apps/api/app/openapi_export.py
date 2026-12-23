"""Export the OpenAPI schemas without a database.

    python -m app.openapi_export <path>              the school API (app.main)
    python -m app.openapi_export --platform <path>   the Super Admin service (app.platform_main)

Importing an app doesn't connect anywhere (the engine is built in the lifespan, which doesn't
run here). Output is sorted and stable so a regenerated file only diffs on real API changes.
Used by `make openapi` -> packages/api-client/openapi*.json.
"""

import json
import sys
from pathlib import Path
from typing import Any

from app.main import app
from app.platform_main import app as platform_app


def _dump(spec: dict[str, Any]) -> str:
    return json.dumps(spec, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def openapi_json() -> str:
    return _dump(app.openapi())


def platform_openapi_json() -> str:
    return _dump(platform_app.openapi())


def main() -> None:
    args = sys.argv[1:]
    platform = args[:1] == ["--platform"]
    if platform:
        args = args[1:]
    if len(args) != 1:
        raise SystemExit("usage: python -m app.openapi_export [--platform] <output.json>")
    out = Path(args[0])
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        platform_openapi_json() if platform else openapi_json(), encoding="utf-8", newline="\n"
    )
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
