"""Module registry plumbing and the per-school module guard (RULES R5.1, R5.2).

A feature module lives in `app/modules/<key>/` and exposes `module = Module(key, router)`.
The list of modules is `app.modules.REGISTRY`; `mount_modules` mounts each router once at
`/api/v1/<key>` with `require_module(<key>)` as a router-level dependency, so no endpoint
of a module can be reached while the module is off for the school (403; data is kept).
"""

from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass

from fastapi import APIRouter, Depends, FastAPI, HTTPException
from sqlalchemy import text

from app.core.schemas import TENANT_ERRORS, UNAUTHORIZED
from app.core.tenancy import CurrentTenantDB


@dataclass(frozen=True)
class Module:
    key: str  # matches tenant_modules.module_key
    router: APIRouter


def students_cap(value: object) -> int | None:
    """The `students_cap` limit of the students module. Limits are free-form JSON: anything
    but a whole number from 0 up means no limit."""
    return value if type(value) is int and value >= 0 else None


ModuleGuard = Callable[[CurrentTenantDB], Awaitable[None]]


def require_module(key: str) -> ModuleGuard:
    """Dependency: 403 unless the module is enabled for the current school."""

    async def module_guard(db: CurrentTenantDB) -> None:
        enabled = (
            await db.session.execute(
                text("SELECT enabled FROM tenant_modules WHERE module_key = :key"),
                {"key": key},
            )
        ).scalar_one_or_none()
        if not enabled:  # missing row or disabled
            raise HTTPException(status_code=403, detail="module not enabled")

    module_guard.module_key = key  # type: ignore[attr-defined]  # lets tests find the guard
    return module_guard


def mount_modules(app: FastAPI, modules: Iterable[Module]) -> None:
    seen: set[str] = set()
    for module in modules:
        if module.key in seen:
            raise ValueError(f"module {module.key!r} registered twice")
        seen.add(module.key)
        app.include_router(
            module.router,
            prefix=f"/api/v1/{module.key}",
            dependencies=[Depends(require_module(module.key))],
            responses={**TENANT_ERRORS, **UNAUTHORIZED},
        )
