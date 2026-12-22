import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.routing import APIRoute
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import api_v1, health
from app.core.config import get_settings
from app.core.db import create_engine
from app.core.modules import mount_modules
from app.modules import REGISTRY

logger = logging.getLogger("app")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    settings.check_safe_to_start()
    if settings.dev_mode:
        logger.warning("DEV_MODE is on: X-Tenant override and a fixed dev user (local only)")
    engine = create_engine(settings.database_url.get_secret_value())
    app.state.sessionmaker = async_sessionmaker(engine, expire_on_commit=False)
    yield
    await engine.dispose()


def operation_id(route: APIRoute) -> str:
    """Stable camelCase ids for the generated client, e.g. `feesModuleInfo` (tag + function
    name). Core endpoints set explicit ids (getTenant, listBranches, ...)."""
    tag = str(route.tags[0]) if route.tags else ""
    words = [w for w in (tag, *route.name.split("_")) if w]
    return words[0].lower() + "".join(w.capitalize() for w in words[1:])


app = FastAPI(
    title="FSS LMS API",
    version="0.0.0",
    lifespan=lifespan,
    generate_unique_id_function=operation_id,
)
app.include_router(health.router)
app.include_router(api_v1.router)
mount_modules(app, REGISTRY)
