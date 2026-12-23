"""Per-school login, tokens, password change and reset (RULES R2.1, R2.4).

Everything runs on the school resolved from the host; usernames, tokens and lockouts are
per school. Error messages never tell whether a username exists.
"""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.mailer import Mailer, get_mailer
from app.core.passwords import (
    MAX_LENGTH,
    burn_verify_time,
    hash_password_async,
    needs_rehash,
    password_problem,
    verify_password_async,
)
from app.core.permissions import permission_module
from app.core.rbac import load_access
from app.core.schemas import TENANT_ERRORS, UNAUTHORIZED, ApiError
from app.core.tenancy import (
    ANONYMOUS_ACTOR,
    PasswordChangeTenantDB,
    PublicTenantDB,
    TenantDB,
    act_as,
)
from app.core.tokens import create_access_token, hash_opaque_token, new_opaque_token

router = APIRouter(prefix="/api/v1/auth", tags=["auth"], responses=TENANT_ERRORS)

INVALID_LOGIN = "invalid username or password"
LOCKED = "too many failed attempts, try again later"
INVALID_REFRESH = "invalid or expired refresh token"
INVALID_RESET = "invalid or expired reset link"
FORGOT_ACCEPTED = "if the account exists, a reset link has been sent"

Password = Annotated[str, Field(min_length=1, max_length=MAX_LENGTH)]
Username = Annotated[str, Field(min_length=1, max_length=64)]
OpaqueToken = Annotated[str, Field(min_length=1, max_length=200)]


class LoginRequest(BaseModel):
    username: Username
    password: Password


class TokenPair(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"  # noqa: S105 (OAuth token type, not a secret)
    expires_in: int  # seconds
    refresh_token: str
    refresh_expires_in: int  # seconds
    must_change_password: bool


class RefreshRequest(BaseModel):
    refresh_token: OpaqueToken


class LogoutRequest(BaseModel):
    refresh_token: OpaqueToken | None = None


class MeRole(BaseModel):
    role_id: UUID
    key: str
    name: str
    branch_id: UUID | None  # None = all branches


class Me(BaseModel):
    id: UUID
    username: str
    must_change_password: bool
    roles: list[MeRole]
    permissions: list[str]  # union over roles, module permissions only for enabled modules
    allowed_branch_ids: list[UUID] | None  # None = all branches


class ChangePasswordRequest(BaseModel):
    current_password: Password
    new_password: Password


class ForgotPasswordRequest(BaseModel):
    username: Username


class ResetPasswordRequest(BaseModel):
    token: OpaqueToken
    new_password: Password


class Message(BaseModel):
    detail: str


def _error(status: int, detail: str) -> JSONResponse:
    """An error response that still COMMITS the request transaction (failed-login counters,
    token revocation). Raising HTTPException would roll those writes back."""
    return JSONResponse(status_code=status, content={"detail": detail})


async def _issue_tokens(
    s: AsyncSession, tenant_id: UUID, user_id: UUID, version: int, must_change: bool
) -> TokenPair:
    settings = get_settings()
    refresh, refresh_hash = new_opaque_token()
    refresh_lifetime = settings.refresh_token_days * 86400
    await s.execute(
        text(
            "INSERT INTO refresh_tokens (user_id, token_hash, expires_at)"
            " VALUES (:uid, :hash, now() + make_interval(secs => :secs))"
        ),
        {"uid": user_id, "hash": refresh_hash, "secs": float(refresh_lifetime)},
    )
    access, lifetime = create_access_token(user_id, tenant_id, version)
    return TokenPair(
        access_token=access,
        expires_in=lifetime,
        refresh_token=refresh,
        refresh_expires_in=refresh_lifetime,
        must_change_password=must_change,
    )


async def _revoke_refresh_tokens(s: AsyncSession, user_id: UUID) -> None:
    await s.execute(
        text(
            "UPDATE refresh_tokens SET revoked_at = now()"
            " WHERE user_id = :uid AND revoked_at IS NULL"
        ),
        {"uid": user_id},
    )


async def _set_password(s: AsyncSession, user_id: UUID, new_password: str) -> int:
    """New hash, clears must-change and lockout, bumps the token version (old access tokens
    die), revokes every refresh token. Returns the new token version."""
    version: int = (
        await s.execute(
            text(
                "UPDATE users SET password_hash = :hash, must_change_password = false,"
                " failed_login_count = 0, locked_until = NULL,"
                " token_version = token_version + 1 WHERE id = :uid RETURNING token_version"
            ),
            {"hash": await hash_password_async(new_password), "uid": user_id},
        )
    ).scalar_one()
    await _revoke_refresh_tokens(s, user_id)
    return version


@router.post(
    "/login",
    operation_id="login",
    response_model=TokenPair,
    responses={
        401: {"model": ApiError, "description": INVALID_LOGIN},
        429: {"model": ApiError, "description": LOCKED},
    },
)
async def login(body: LoginRequest, db: PublicTenantDB) -> TokenPair | JSONResponse:
    s = db.session
    settings = get_settings()
    user = (
        await s.execute(
            text(
                "SELECT id, password_hash, status, must_change_password, token_version,"
                " coalesce(locked_until > now(), false) AS locked"
                " FROM users WHERE lower(username) = lower(:username)"
                # Serialise parallel logins per user so failed attempts count exactly.
                " FOR UPDATE"
            ),
            {"username": body.username},
        )
    ).first()
    if user is None or user.status != "active":
        await burn_verify_time(body.password)
        return _error(401, INVALID_LOGIN)
    if user.locked:
        return _error(429, LOCKED)
    if not await verify_password_async(user.password_hash, body.password):
        await act_as(s, ANONYMOUS_ACTOR)
        await s.execute(
            text(
                "UPDATE users SET"
                " failed_login_count = CASE WHEN failed_login_count + 1 >= :max THEN 0"
                "   ELSE failed_login_count + 1 END,"
                " locked_until = CASE WHEN failed_login_count + 1 >= :max"
                "   THEN now() + make_interval(mins => :mins) ELSE locked_until END"
                " WHERE id = :uid"
            ),
            {"max": settings.max_failed_logins, "mins": settings.lockout_minutes, "uid": user.id},
        )
        return _error(401, INVALID_LOGIN)

    await act_as(s, user.id)
    new_hash = (
        await hash_password_async(body.password) if needs_rehash(user.password_hash) else None
    )
    await s.execute(
        text(
            "UPDATE users SET failed_login_count = 0, locked_until = NULL,"
            " last_login_at = now(), password_hash = coalesce(:new_hash, password_hash)"
            " WHERE id = :uid"
        ),
        {"uid": user.id, "new_hash": new_hash},
    )
    return await _issue_tokens(
        s, db.tenant_id, user.id, user.token_version, user.must_change_password
    )


@router.post(
    "/refresh",
    operation_id="refreshTokens",
    response_model=TokenPair,
    responses={401: {"model": ApiError, "description": INVALID_REFRESH}},
)
async def refresh(body: RefreshRequest, db: PublicTenantDB) -> TokenPair | JSONResponse:
    """Rotate: the presented refresh token is revoked and a new pair is issued. Presenting
    an already-revoked token (theft or replay) revokes all of that user's sessions."""
    s = db.session
    row = (
        await s.execute(
            text(
                "SELECT r.id, r.user_id, r.revoked_at IS NOT NULL AS revoked,"
                " r.expires_at <= now() AS expired, u.status, u.token_version,"
                " u.must_change_password"
                " FROM refresh_tokens r JOIN users u ON u.id = r.user_id"
                " WHERE r.token_hash = :hash"
                # A concurrent refresh with the same token waits here, then sees it revoked.
                " FOR UPDATE OF r"
            ),
            {"hash": hash_opaque_token(body.refresh_token)},
        )
    ).first()
    if row is None:
        return _error(401, INVALID_REFRESH)
    await act_as(s, row.user_id)
    if row.revoked:
        await _revoke_refresh_tokens(s, row.user_id)
        return _error(401, INVALID_REFRESH)
    if row.expired or row.status != "active":
        return _error(401, INVALID_REFRESH)
    await s.execute(
        text("UPDATE refresh_tokens SET revoked_at = now() WHERE id = :id"), {"id": row.id}
    )
    return await _issue_tokens(
        s, db.tenant_id, row.user_id, row.token_version, row.must_change_password
    )


@router.post("/logout", operation_id="logout", status_code=204, responses=UNAUTHORIZED)
async def logout(db: PasswordChangeTenantDB, body: LogoutRequest | None = None) -> Response:
    """Revokes the given refresh token (if it is this user's). The access token simply
    expires (at most access_token_minutes)."""
    if body and body.refresh_token:
        await db.session.execute(
            text(
                "UPDATE refresh_tokens SET revoked_at = now()"
                " WHERE token_hash = :hash AND user_id = :uid AND revoked_at IS NULL"
            ),
            {"hash": hash_opaque_token(body.refresh_token), "uid": db.user_id},
        )
    return Response(status_code=204)


@router.get("/me", operation_id="getMe", responses=UNAUTHORIZED)
async def me(db: PasswordChangeTenantDB) -> Me:
    row = (
        await db.session.execute(
            text("SELECT id, username, must_change_password FROM users WHERE id = :uid"),
            {"uid": db.user_id},
        )
    ).one()
    access = await load_access(db.session, row.id)
    enabled = set(
        (
            await db.session.execute(text("SELECT module_key FROM tenant_modules WHERE enabled"))
        ).scalars()
    )
    permissions = sorted(
        p
        for p in access.all_permissions()
        if (permission_module(p) or "") in enabled or permission_module(p) is None
    )
    scope = access.allowed_branch_ids()
    return Me(
        **row._asdict(),
        roles=[
            MeRole(role_id=g.role_id, key=g.role_key, name=g.role_name, branch_id=g.branch_id)
            for g in access.grants
        ],
        permissions=permissions,
        allowed_branch_ids=None if scope is None else sorted(scope),
    )


def _current_user_id(db: TenantDB) -> UUID:
    if db.user_id is None:  # unreachable: PasswordChangeTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    return db.user_id


@router.post(
    "/change-password",
    operation_id="changePassword",
    response_model=TokenPair,
    responses={
        **UNAUTHORIZED,
        400: {"model": ApiError, "description": "Wrong current or weak new password"},
    },
)
async def change_password(
    body: ChangePasswordRequest, db: PasswordChangeTenantDB
) -> TokenPair | JSONResponse:
    """Needs the current password. Returns a fresh token pair: all earlier access and
    refresh tokens of this user stop working."""
    s = db.session
    uid = _current_user_id(db)
    user = (
        await s.execute(
            text("SELECT username, password_hash FROM users WHERE id = :uid"), {"uid": uid}
        )
    ).one()
    if not await verify_password_async(user.password_hash, body.current_password):
        return _error(400, "current password is incorrect")
    if body.new_password == body.current_password:
        return _error(400, "new password must be different")
    problem = password_problem(body.new_password, user.username)
    if problem:
        return _error(400, problem)
    version = await _set_password(s, uid, body.new_password)
    return await _issue_tokens(s, db.tenant_id, uid, version, must_change=False)


@router.post("/forgot-password", operation_id="forgotPassword", status_code=202)
async def forgot_password(
    body: ForgotPasswordRequest,
    db: PublicTenantDB,
    mailer: Annotated[Mailer, Depends(get_mailer)],
) -> Message:
    """Always 202 with the same message, whether or not the username exists."""
    s = db.session
    user_id = (
        await s.execute(
            text(
                "SELECT id FROM users WHERE lower(username) = lower(:username)"
                " AND status = 'active'"
            ),
            {"username": body.username},
        )
    ).scalar_one_or_none()
    if user_id is not None:
        token, token_hash = new_opaque_token()
        await act_as(s, ANONYMOUS_ACTOR)
        await s.execute(
            text(
                "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)"
                " VALUES (:uid, :hash, now() + make_interval(mins => :mins))"
            ),
            {"uid": user_id, "hash": token_hash, "mins": get_settings().reset_token_minutes},
        )
        mailer.send_password_reset(db.tenant_id, user_id, token)
    return Message(detail=FORGOT_ACCEPTED)


@router.post(
    "/reset-password",
    operation_id="resetPassword",
    response_model=Message,
    responses={400: {"model": ApiError, "description": "Invalid/expired link or weak password"}},
)
async def reset_password(body: ResetPasswordRequest, db: PublicTenantDB) -> Message | JSONResponse:
    """Single use; on success every reset link and session of the user is invalidated."""
    s = db.session
    row = (
        await s.execute(
            text(
                "SELECT t.id, t.user_id, u.username FROM password_reset_tokens t"
                " JOIN users u ON u.id = t.user_id"
                " WHERE t.token_hash = :hash AND t.used_at IS NULL AND t.expires_at > now()"
                " AND u.status = 'active'"
            ),
            {"hash": hash_opaque_token(body.token)},
        )
    ).first()
    if row is None:
        return _error(400, INVALID_RESET)
    problem = password_problem(body.new_password, row.username)
    if problem:
        return _error(400, problem)  # the link stays usable for a better password
    await act_as(s, row.user_id)
    await s.execute(
        text(
            "UPDATE password_reset_tokens SET used_at = now()"
            " WHERE user_id = :uid AND used_at IS NULL"
        ),
        {"uid": row.user_id},
    )
    await _set_password(s, row.user_id, body.new_password)
    return Message(detail="password updated")
