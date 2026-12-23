"""Shared platform helpers: error shapes, validation, module keys, school lookups."""

import re
from collections.abc import Iterable
from typing import Annotated
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import HTTPException
from pydantic import AfterValidator
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.schemas import UNAUTHORIZED, ApiError
from app.modules import REGISTRY

MODULE_KEYS = frozenset(m.key for m in REGISTRY)
SLUG_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
HOST_RE = re.compile(
    r"^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$"
)
# Names a school must never take: they would shadow platform/infra hosts (security L3).
RESERVED_NAMES = frozenset(
    {"admin", "api", "www", "platform", "app", "mail", "static", "assets", "cdn", "login", "auth"}
)
HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

ERRORS: dict[int | str, dict[str, object]] = {
    **UNAUTHORIZED,
    404: {"model": ApiError, "description": "Not found"},
    409: {"model": ApiError, "description": "Conflicts with existing data"},
}


def not_found(what: str) -> HTTPException:
    return HTTPException(status_code=404, detail=f"{what} not found")


def _slug(v: str) -> str:
    if not SLUG_RE.fullmatch(v) or len(v) > 63:
        raise ValueError("slug: lowercase letters, digits and single hyphens, up to 63 characters")
    return v


def _host(v: str) -> str:
    v = v.strip().lower().rstrip(".")
    if not HOST_RE.fullmatch(v):
        raise ValueError("host must be a plain DNS name (no scheme, port or path)")
    return v


def _color(v: str) -> str:
    if not HEX_COLOR_RE.fullmatch(v):
        raise ValueError("colour must look like #1d4ed8")
    return v


def _logo(v: str) -> str:
    """Same-origin path only (security C1): starts with one '/', no backslash, no scheme/host."""
    parts = urlsplit(v)
    bad = (
        not v.startswith("/")
        or v.startswith("//")
        or "\\" in v
        or any(ord(c) < 33 or ord(c) == 127 for c in v)
        or parts.scheme
        or parts.netloc
    )
    if bad:
        raise ValueError("logo must be a same-origin path such as /logos/school.svg")
    return v


Slug = Annotated[str, AfterValidator(_slug)]
Host = Annotated[str, AfterValidator(_host)]
Color = Annotated[str, AfterValidator(_color)]
LogoPath = Annotated[str, AfterValidator(_logo)]


def check_module_keys(keys: Iterable[str]) -> None:
    unknown = sorted(set(keys) - MODULE_KEYS)
    if unknown:
        raise HTTPException(status_code=422, detail=f"unknown module(s): {', '.join(unknown)}")


async def tenant_row(s: AsyncSession, tenant_id: UUID) -> dict[str, object]:
    row = (
        await s.execute(
            text("SELECT id, slug, name, status FROM tenants WHERE id = :id"), {"id": tenant_id}
        )
    ).first()
    if row is None:
        raise not_found("school")
    return dict(row._asdict())
