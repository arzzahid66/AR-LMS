"""Static and startup guards (no database needed)."""

import re
import tomllib
from pathlib import Path

import pytest
from pydantic import SecretStr

from app.core.config import Settings
from app.main import app

API_ROOT = Path(__file__).resolve().parents[1]
APP_DIR = API_ROOT / "app"
TENANCY = APP_DIR / "core" / "tenancy.py"

# Changing the tenant/user context is tenancy.py's job alone (T5): one stray set_config or
# SET can switch schools mid-transaction or leave a session-level setting on a pooled
# connection for the next school's request.
CONTEXT_WRITE = re.compile(r"set_config\s*\(|\bSET\s+(LOCAL\s+|SESSION\s+)?app\.", re.IGNORECASE)


def test_tenant_context_is_only_set_in_tenancy_module() -> None:
    offenders = [
        f"{path.relative_to(API_ROOT)}:{n}"
        for path in APP_DIR.rglob("*.py")
        if path != TENANCY
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1)
        if CONTEXT_WRITE.search(line)
    ]
    assert offenders == []
    assert CONTEXT_WRITE.search(TENANCY.read_text(encoding="utf-8"))  # the pattern still matches


def test_sql_injection_lint_stays_on() -> None:
    """ruff S608 (SQL built from strings) must stay enabled and never be silenced in app/."""
    ruff = tomllib.loads((API_ROOT / "pyproject.toml").read_text(encoding="utf-8"))["tool"]["ruff"]
    lint = ruff["lint"]
    assert "S" in lint["select"] or "S608" in lint["select"]
    assert "S608" not in lint.get("ignore", [])
    for pattern, rules in lint.get("per-file-ignores", {}).items():
        assert not pattern.startswith("app"), f"per-file-ignores for {pattern}: {rules}"
    noqa = [
        str(p.relative_to(API_ROOT))
        for p in APP_DIR.rglob("*.py")
        if "S608" in p.read_text(encoding="utf-8")
    ]
    assert noqa == []


def _settings(**kwargs: object) -> Settings:
    return Settings(database_url=SecretStr("postgresql+asyncpg://u:p@h/db"), **kwargs)  # type: ignore[arg-type]


@pytest.mark.parametrize("env", ["production", "staging", "test", ""])
def test_dev_mode_refused_outside_local(env: str) -> None:
    with pytest.raises(RuntimeError, match="DEV_MODE is only allowed with APP_ENV=local"):
        _settings(dev_mode=True, app_env=env).check_safe_to_start()


def test_dev_mode_allowed_locally_and_off_everywhere() -> None:
    _settings(dev_mode=True, app_env="local").check_safe_to_start()
    _settings(dev_mode=False, app_env="production").check_safe_to_start()
    assert Settings.model_fields["app_env"].default == "production"
    assert Settings.model_fields["dev_mode"].default is False


@pytest.mark.anyio
async def test_app_refuses_to_start_with_dev_mode_outside_local(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bad = _settings(dev_mode=True, app_env="production")
    monkeypatch.setattr("app.main.get_settings", lambda: bad)
    with pytest.raises(RuntimeError, match="refusing to start"):
        async with app.router.lifespan_context(app):
            pass  # pragma: no cover
