"""Super Admin service entrypoint: `uvicorn app.platform_main:app --port 8001`.

A separate ASGI app from `app.main` (the school API): nothing here is mounted on a school's
host and the school API mounts nothing from here.
"""

import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.routing import APIRoute
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.body import MAX_BODY_BYTES
from app.core.db import create_engine
from app.platform import audit, auth, flags, plans, schools
from app.platform.config import get_platform_settings

logger = logging.getLogger("app.platform")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_platform_settings()
    settings.check_safe_to_start()
    engine = create_engine(settings.platform_database_url.get_secret_value())
    app.state.sessionmaker = async_sessionmaker(engine, expire_on_commit=False)
    yield
    await engine.dispose()


def operation_id(route: APIRoute) -> str:
    tag = str(route.tags[0]) if route.tags else ""
    words = [w for w in (tag, *route.name.split("_")) if w]
    return words[0].lower() + "".join(w.capitalize() for w in words[1:])


def docs_routes(app_env: str) -> dict[str, str | None]:
    """/docs and /openapi.json only when APP_ENV=local; the committed schema is for the rest."""
    if app_env == "local":
        return {"docs_url": "/docs", "redoc_url": "/redoc", "openapi_url": "/openapi.json"}
    return {"docs_url": None, "redoc_url": None, "openapi_url": None}


app = FastAPI(
    title="FSS LMS Platform API",
    version="0.0.0",
    lifespan=lifespan,
    generate_unique_id_function=operation_id,
    max_body_size=MAX_BODY_BYTES,
    **docs_routes(os.environ.get("APP_ENV", "production")),  # type: ignore[arg-type]
)


@app.get("/health", include_in_schema=False)
async def health() -> dict[str, str]:
    return {"status": "ok"}


for _router in (auth.router, schools.router, plans.router, flags.router, audit.router):
    app.include_router(_router)
