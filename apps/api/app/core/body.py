"""Read a request body BEFORE any database work starts.

FastAPI reads a JSON body before it solves dependencies, but an endpoint that reads the body
itself does so inside the request's transaction: a slow client then holds a pooled database
connection, and a few of them stop every school. A router with `route_class=body_first(...)`
checks the access token's signature (no database), then reads the body with a size and a time
limit; only then do the module guard, authentication and permission dependencies open the
transaction and make their usual checks. `request.body()` returns the bytes already read.
"""

from collections.abc import Callable, Coroutine
from typing import Any

import anyio
from fastapi import HTTPException, Request, Response
from fastapi.routing import APIRoute
from starlette.requests import ClientDisconnect

from app.core.tokens import decode_access_token

READ_SECONDS = 30


def _require_signed_token(request: Request) -> None:
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or decode_access_token(token.strip()) is None:
        raise HTTPException(
            status_code=401, detail="not authenticated", headers={"WWW-Authenticate": "Bearer"}
        )


async def _read(request: Request, limit: int, too_large: str) -> bytes:
    refused = HTTPException(status_code=413, detail=too_large)
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > limit:
        raise refused
    content = bytearray()
    try:
        with anyio.fail_after(READ_SECONDS):
            async for chunk in request.stream():
                content += chunk
                if len(content) > limit:
                    raise refused
    except TimeoutError:
        raise HTTPException(status_code=408, detail="the upload took too long") from None
    except ClientDisconnect:
        raise HTTPException(status_code=400, detail="the upload was cut off") from None
    return bytes(content)


def body_first(limit_for: Callable[[str], int], too_large: str) -> type[APIRoute]:
    """`limit_for(endpoint function name)` = the most bytes that route accepts."""

    class BodyFirstRoute(APIRoute):
        def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
            handler = super().get_route_handler()
            limit = limit_for(self.name)

            async def read_then_handle(request: Request) -> Response:
                if request.method in ("POST", "PUT", "PATCH"):
                    _require_signed_token(request)
                    # Starlette's own cache: body() and stream() give these bytes from now on
                    request._body = await _read(request, limit, too_large)
                return await handler(request)

            return read_then_handle

    return BodyFirstRoute
