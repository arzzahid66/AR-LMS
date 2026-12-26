import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import api_v1, auth, health, iam
from app.core.body import MAX_BODY_BYTES
from app.core.config import get_settings
from app.core.db import create_engine
from app.core.flags import require_flag
from app.core.modules import mount_modules, require_module
from app.core.parents import FLAG as PARENT_FLAG
from app.core.schemas import TENANT_ERRORS, UNAUTHORIZED
from app.modules import REGISTRY, attendance, fees, students

logger = logging.getLogger("app")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    settings.check_safe_to_start()
    if settings.dev_mode:
        logger.warning("DEV_MODE is on: X-Tenant header overrides the host (local only)")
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


def docs_routes(app_env: str) -> dict[str, str | None]:
    """/docs, /redoc and /openapi.json only when APP_ENV=local (security C4). The committed
    packages/api-client/openapi.json is the schema for everyone else."""
    if app_env == "local":
        return {"docs_url": "/docs", "redoc_url": "/redoc", "openapi_url": "/openapi.json"}
    return {"docs_url": None, "redoc_url": None, "openapi_url": None}


app = FastAPI(
    title="FSS LMS API",
    version="0.0.0",
    lifespan=lifespan,
    generate_unique_id_function=operation_id,
    max_body_size=MAX_BODY_BYTES,
    # Read from the environment directly: the app object exists before Settings is built
    # (the OpenAPI export runs without DATABASE_URL/JWT_SECRET). Same default as Settings.
    **docs_routes(os.environ.get("APP_ENV", "production")),  # type: ignore[arg-type]
)


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError) -> Response:
    """The usual 422 repeats the input, which can't be written as JSON if it holds a lone
    surrogate, NaN or Infinity (that was a 500). Then the answer leaves the input out."""
    try:
        return await request_validation_exception_handler(request, exc)
    except ValueError:  # UnicodeEncodeError is one too
        errors = jsonable_encoder(
            [{"type": e["type"], "loc": e["loc"], "msg": e["msg"]} for e in exc.errors()]
        )
        for e in errors:  # a key of the body can be part of `loc`
            e["loc"] = [
                p.encode(errors="replace").decode() if isinstance(p, str) else p for p in e["loc"]
            ]
        return JSONResponse({"detail": errors}, status_code=422)


app.include_router(health.router)
app.include_router(auth.router)
app.include_router(api_v1.router)
app.include_router(iam.router)
mount_modules(app, REGISTRY)
# Each module's parent routes, gated like the module itself plus the parent portal's flag.
for module, parent_router in (
    (students.module, students.parent_router),
    (attendance.module, attendance.parent_router),
    (fees.module, fees.parent_router),
):
    app.include_router(
        parent_router,
        prefix="/api/v1/parent",
        dependencies=[Depends(require_module(module.key)), Depends(require_flag(PARENT_FLAG))],
        responses={**TENANT_ERRORS, **UNAUTHORIZED},
    )
