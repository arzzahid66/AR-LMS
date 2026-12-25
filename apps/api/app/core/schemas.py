"""Shared API schemas."""

from datetime import time
from typing import Annotated

from pydantic import AfterValidator, BaseModel


def _wall_clock(value: time) -> time:
    if value.tzinfo is not None:
        raise ValueError("give the school's local time, without a timezone")
    return value.replace(second=0, microsecond=0)


# A time of day on the school's clock, to the minute.
LocalTime = Annotated[time, AfterValidator(_wall_clock)]


class ApiError(BaseModel):
    """Error body for 4xx/5xx responses (FastAPI's HTTPException shape)."""

    detail: str


# Responses every tenant-scoped endpoint can return (documented in OpenAPI for the client).
TENANT_ERRORS: dict[int | str, dict[str, object]] = {
    403: {
        "model": ApiError,
        "description": "School suspended, password change required, or module/feature off",
    },
    404: {"model": ApiError, "description": "Unknown school (host not registered)"},
}
# Added to every route that needs a signed-in user (all but the explicit public ones).
UNAUTHORIZED: dict[int | str, dict[str, object]] = {
    401: {"model": ApiError, "description": "Missing, invalid or other-school access token"},
}
