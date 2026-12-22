"""Shared API schemas."""

from pydantic import BaseModel


class ApiError(BaseModel):
    """Error body for 4xx/5xx responses (FastAPI's HTTPException shape)."""

    detail: str


# Responses every tenant-scoped endpoint can return (documented in OpenAPI for the client).
TENANT_ERRORS: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "School suspended, or module/feature not enabled"},
    404: {"model": ApiError, "description": "Unknown school (host not registered)"},
}
