"""OpenAPI export for the generated client (packages/api-client). No database needed."""

import json
import os
import subprocess
import sys
from pathlib import Path

from app.openapi_export import openapi_json, platform_openapi_json

API_ROOT = Path(__file__).resolve().parents[1]
COMMITTED = API_ROOT.parents[1] / "packages" / "api-client" / "openapi.json"


def test_export_needs_no_database(tmp_path: Path) -> None:
    env = {k: v for k, v in os.environ.items() if not k.endswith("DATABASE_URL")}
    out = tmp_path / "openapi.json"
    subprocess.run(  # noqa: S603 (fixed argv, our own interpreter)
        [sys.executable, "-m", "app.openapi_export", str(out)],
        cwd=API_ROOT,
        env=env,
        check=True,
        capture_output=True,
    )
    assert out.read_text(encoding="utf-8") == openapi_json()  # deterministic


def test_committed_schema_is_current() -> None:
    assert COMMITTED.exists(), "run `make openapi`"
    assert COMMITTED.read_text(encoding="utf-8") == openapi_json(), "run `make openapi`"


def test_operation_ids_are_stable_and_unique() -> None:
    spec = json.loads(openapi_json())
    ops = {
        (method.upper(), path): op["operationId"]
        for path, item in spec["paths"].items()
        for method, op in item.items()
    }
    assert len(set(ops.values())) == len(ops)
    assert ops[("GET", "/api/v1/tenant")] == "getTenant"
    assert ops[("GET", "/api/v1/branches")] == "listBranches"
    assert ops[("POST", "/api/v1/branches")] == "createBranch"
    assert ops[("GET", "/api/v1/fees")] == "feesModuleInfo"
    schemas = spec["components"]["schemas"]
    assert {"PublicTenant", "Branch", "BranchCreate", "ApiError"} <= set(schemas)
    assert set(schemas["PublicTenant"]["required"]) == set(schemas["PublicTenant"]["properties"])


PLATFORM_COMMITTED = COMMITTED.with_name("openapi-platform.json")


def test_committed_platform_schema_is_current() -> None:
    assert PLATFORM_COMMITTED.exists(), "run `make openapi`"
    assert PLATFORM_COMMITTED.read_text(encoding="utf-8") == platform_openapi_json(), (
        "run `make openapi`"
    )


def test_platform_schema_is_separate_from_the_school_schema() -> None:
    school = json.loads(openapi_json())["paths"]
    platform = json.loads(platform_openapi_json())["paths"]
    assert not any(p.startswith("/platform") for p in school)
    assert platform and all(p.startswith("/platform/v1/") for p in platform)
    ops = [op["operationId"] for item in platform.values() for op in item.values()]
    assert len(set(ops)) == len(ops)
    assert {"platformLogin", "platformTotp", "createSchool", "suspendSchool"} <= set(ops)
