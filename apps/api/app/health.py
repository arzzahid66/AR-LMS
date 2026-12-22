import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.core.schemas import ApiError

router = APIRouter(prefix="/health", tags=["health"])

DB_CHECK_TIMEOUT_SECONDS = 3


@router.get("", operation_id="health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@router.get(
    "/db",
    operation_id="healthDb",
    responses={503: {"model": ApiError, "description": "Database unavailable"}},
)
async def health_db(session: Annotated[AsyncSession, Depends(get_session)]) -> dict[str, str]:
    try:
        # PgBouncer accepts the connection even when Postgres is down; don't wait for its queue.
        async with asyncio.timeout(DB_CHECK_TIMEOUT_SECONDS):
            await session.execute(text("SELECT 1"))
    except (SQLAlchemyError, OSError, TimeoutError) as exc:
        # Don't leak connection details (host, user) to the caller.
        raise HTTPException(status_code=503, detail="database unavailable") from exc
    return {"status": "ok"}
