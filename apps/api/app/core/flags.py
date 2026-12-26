"""Feature flags for the current school (RULES R9.4).

Stages: off -> false; pilot -> true only for listed schools; general -> true; retired -> true
(the feature is permanent; remove the flag from code later). The DB function
enabled_feature_flags() does the evaluation for the current tenant; fss_app can't read the
flag tables themselves. No cache: a stage change applies to the next request.
"""

from collections.abc import Awaitable, Callable

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.tenancy import CurrentTenantDB


async def enabled_flags(session: AsyncSession) -> list[str]:
    rows = await session.execute(text("SELECT enabled_feature_flags()"))
    return list(rows.scalars())


async def is_enabled(session: AsyncSession, key: str) -> bool:
    return key in await enabled_flags(session)


def require_flag(key: str) -> Callable[[CurrentTenantDB], Awaitable[None]]:
    """Dependency: 403 unless the flag is on for the current school."""

    async def flag_guard(db: CurrentTenantDB) -> None:
        if not await is_enabled(db.session, key):
            raise HTTPException(status_code=403, detail="feature not enabled")

    flag_guard.flag_key = key  # type: ignore[attr-defined]  # lets tests find the guard
    return flag_guard
