import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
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


app = FastAPI(title="FSS LMS API", version="0.0.0", lifespan=lifespan)
app.include_router(health.router)
app.include_router(api_v1.router)
mount_modules(app, REGISTRY)
