"""Per-school login, tokens, password change and reset (RULES R2.1, R2.4).

Everything runs on the school resolved from the host; usernames, tokens and lockouts are
per school. Error messages never tell whether a username exists, or is locked.

Login, change-password and reset-password wait in PASSWORD_QUEUE with no database connection,
and never hold one while argon2 runs: they read in one short transaction, hash, then write in a
second one that locks the user and checks that nothing changed in between.
"""

from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import Row, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.gate import FairQueue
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
from app.core.push import drop_phone, drop_user_phones
from app.core.rbac import load_access
from app.core.schemas import TENANT_ERRORS, UNAUTHORIZED, ApiError
from app.core.tenancy import (
    ANONYMOUS_ACTOR,
    Auth,
    PasswordChangeTenantDB,
    PublicTenantDB,
    TenantDB,
    act_as,
    client_ip,
    password_change_user,
    public_without_db,
    request_host,
    tenant_transaction,
    unauthorized,
)
from app.core.tokens import create_access_token, hash_opaque_token, new_opaque_token
from app.core.users import revoke_refresh_tokens

router = APIRouter(prefix="/api/v1/auth", tags=["auth"], responses=TENANT_ERRORS)

# The same words for a wrong password, an unknown username and a locked account.
INVALID_LOGIN = "incorrect username or password, or too many tries"
# Only after the right password: a wrong one gets INVALID_LOGIN like everyone's.
EXPIRED_PASSWORD = "this temporary password has expired: ask the school office for a new one"  # noqa: S105 (a message)
PASSWORD_QUEUE = FairQueue()
BUSY_RESPONSE: dict[int | str, dict[str, object]] = {
    503: {"model": ApiError, "description": "Too many sign-ins at once (see Retry-After)"}
}
INVALID_REFRESH = "invalid or expired refresh token"
INVALID_RESET = "invalid or expired reset link"
FORGOT_ACCEPTED = "if the account exists, a reset link has been sent"

Password = Annotated[str, Field(min_length=1, max_length=MAX_LENGTH)]
Username = Annotated[str, Field(min_length=1, max_length=64)]
OpaqueToken = Annotated[str, Field(min_length=1, max_length=200)]


class LoginRequest(BaseModel):
    username: Username
    password: Password
    # This phone's push endpoint, if the browser has one: alerts to another login stop.
    # No constraints: a validation error would echo the value.
    push_endpoint: str | None = None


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
    push_endpoint: str | None = None  # this phone stops getting alerts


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


async def _set_password(s: AsyncSession, user_id: UUID, password_hash: str) -> int:
    """New hash, clears must-change and lockout, bumps the token version (old access tokens
    die), revokes every refresh token. Returns the new token version."""
    version: int = (
        await s.execute(
            text(
                "UPDATE users SET password_hash = :hash, must_change_password = false,"
                " failed_login_count = 0, locked_until = NULL, temp_password_expires_at = NULL,"
                " token_version = token_version + 1 WHERE id = :uid RETURNING token_version"
            ),
            {"hash": password_hash, "uid": user_id},
        )
    ).scalar_one()
    await revoke_refresh_tokens(s, user_id)
    return version


async def _locked_user(s: AsyncSession, user_id: UUID) -> Row[Any] | None:
    """The user as it is now, locked until commit (an office reset waits, or we see it)."""
    return (
        await s.execute(
            text(
                "SELECT password_hash, status, must_change_password, token_version,"
                " coalesce(locked_until > now(), false) AS locked,"
                " coalesce(temp_password_expires_at <= now(), false) AS expired"
                " FROM users WHERE id = :uid FOR UPDATE"
            ),
            {"uid": user_id},
        )
    ).first()


@router.post(
    "/login",
    operation_id="login",
    response_model=TokenPair,
    responses={
        401: {"model": ApiError, "description": INVALID_LOGIN},
        403: {"model": ApiError, "description": "Temporary password expired, or school suspended"},
        **BUSY_RESPONSE,
    },
    dependencies=[Depends(public_without_db)],
)
async def login(body: LoginRequest, request: Request) -> TokenPair | JSONResponse:
    async with PASSWORD_QUEUE.turn(request_host(request), client_ip(request)):
        return await _login(body, request)


async def _login(body: LoginRequest, request: Request) -> TokenPair | JSONResponse:
    async with tenant_transaction(request, Auth.PUBLIC) as db:
        user = (
            await db.session.execute(
                text(
                    "SELECT id, password_hash, status,"
                    " coalesce(locked_until > now(), false) AS locked"
                    " FROM users WHERE lower(username) = lower(:username)"
                ),
                {"username": body.username},
            )
        ).first()
    # Every failure does the same work (one verify, a second transaction, the same statements),
    # so timing doesn't tell whether the username exists. No connection while argon2 runs.
    open_to_try = user is not None and user.status == "active" and not user.locked
    if user is None:
        await burn_verify_time(body.password)
        correct = False
    else:
        correct = await verify_password_async(user.password_hash, body.password)
    new_hash = (
        await hash_password_async(body.password)
        if user is not None and correct and open_to_try and needs_rehash(user.password_hash)
        else None
    )
    async with tenant_transaction(request, Auth.PUBLIC) as db:
        s = db.session
        settings = get_settings()
        # Parallel tries for one user take turns here, so failed attempts count exactly and a
        # guess arriving after the lock is refused even when it is right.
        now = await _locked_user(s, user.id if user else ANONYMOUS_ACTOR)  # nil id: no row
        counts = (
            user is not None
            and now is not None
            and now.status == "active"
            and not now.locked
            and now.password_hash == user.password_hash  # not changed while we were checking
        )
        if user is None or now is None or not (correct and counts):
            # a transaction id for every failure: each commit waits for the disk alike
            await s.execute(text("SELECT pg_current_xact_id()"))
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
                {
                    "max": settings.max_failed_logins,
                    "mins": settings.lockout_minutes,
                    # nothing to count (unknown, locked, disabled): the nil id matches no row,
                    # so no write and no audit row, however many names are tried
                    "uid": user.id if user and counts else ANONYMOUS_ACTOR,
                },
            )
            return _error(401, INVALID_LOGIN)
        if now.expired:
            return _error(403, EXPIRED_PASSWORD)

        await act_as(s, user.id)
        await s.execute(
            text(
                "UPDATE users SET failed_login_count = 0, locked_until = NULL,"
                " last_login_at = now(), password_hash = coalesce(:new_hash, password_hash)"
                " WHERE id = :uid"
            ),
            {"uid": user.id, "new_hash": new_hash},
        )
        if body.push_endpoint:
            await drop_phone(s, body.push_endpoint, keep_user=user.id)
        return await _issue_tokens(
            s, db.tenant_id, user.id, now.token_version, now.must_change_password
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
    token = {"hash": hash_opaque_token(body.refresh_token)}
    owner = (
        await s.execute(text("SELECT user_id FROM refresh_tokens WHERE token_hash = :hash"), token)
    ).scalar_one_or_none()
    if owner is not None:
        # The user first, then the token: the order a reset or disable takes them, so the two
        # can't deadlock. The token is read after, as they left it.
        await s.execute(text("SELECT 1 FROM users WHERE id = :id FOR KEY SHARE"), {"id": owner})
    row = (
        await s.execute(
            text(
                "SELECT r.id, r.user_id, r.revoked_at IS NOT NULL AS revoked,"
                " r.expires_at <= now()"
                "   OR coalesce(u.temp_password_expires_at <= now(), false) AS expired,"
                " u.status, u.token_version,"
                " u.must_change_password"
                " FROM refresh_tokens r JOIN users u ON u.id = r.user_id"
                " WHERE r.token_hash = :hash"
                # A concurrent refresh with the same token waits here, then sees it revoked.
                " FOR UPDATE OF r"
            ),
            token,
        )
    ).first()
    if row is None:
        return _error(401, INVALID_REFRESH)
    await act_as(s, row.user_id)
    if row.revoked:
        await revoke_refresh_tokens(s, row.user_id)
        await drop_user_phones(s, row.user_id)  # a stolen session may have turned one on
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
    """Revokes the given refresh token (if it is this user's) and stops alerts to the given
    phone. The access token simply expires (at most access_token_minutes)."""
    if body and body.push_endpoint:
        await drop_phone(db.session, body.push_endpoint)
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
        **BUSY_RESPONSE,
        400: {"model": ApiError, "description": "Wrong current or weak new password"},
    },
    dependencies=[Depends(password_change_user)],
)
async def change_password(
    body: ChangePasswordRequest, request: Request
) -> TokenPair | JSONResponse:
    """Needs the current password. Returns a fresh token pair: all earlier access and
    refresh tokens of this user stop working."""
    async with PASSWORD_QUEUE.turn(request_host(request), client_ip(request)):
        return await _change_password(body, request)


async def _change_password(
    body: ChangePasswordRequest, request: Request
) -> TokenPair | JSONResponse:
    async with tenant_transaction(request, Auth.USER_MUST_CHANGE_OK) as db:
        uid = _current_user_id(db)
        user = (
            await db.session.execute(
                text("SELECT username, password_hash, token_version FROM users WHERE id = :uid"),
                {"uid": uid},
            )
        ).one()
    if not await verify_password_async(user.password_hash, body.current_password):
        return _error(400, "current password is incorrect")
    if body.new_password == body.current_password:
        return _error(400, "new password must be different")
    problem = password_problem(body.new_password, user.username)
    if problem:
        return _error(400, problem)
    new_hash = await hash_password_async(body.new_password)
    async with tenant_transaction(request, Auth.USER_MUST_CHANGE_OK) as db:
        now = await _locked_user(db.session, uid)
        # An office reset or disable that got in between wins: this session is over.
        if (
            now is None
            or now.status != "active"
            or now.token_version != user.token_version
            or now.password_hash != user.password_hash
        ):
            raise unauthorized()
        version = await _set_password(db.session, uid, new_hash)
        return await _issue_tokens(db.session, db.tenant_id, uid, version, must_change=False)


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
    responses={
        400: {"model": ApiError, "description": "Invalid/expired link or weak password"},
        **BUSY_RESPONSE,
    },
    dependencies=[Depends(public_without_db)],
)
async def reset_password(body: ResetPasswordRequest, request: Request) -> Message | JSONResponse:
    """Single use; on success every reset link and session of the user is invalidated."""
    async with PASSWORD_QUEUE.turn(request_host(request), client_ip(request)):
        return await _reset_password(body, request)


_RESET_LINK = text(
    "SELECT t.user_id, u.username FROM password_reset_tokens t JOIN users u ON u.id = t.user_id"
    " WHERE t.token_hash = :hash AND t.used_at IS NULL AND t.expires_at > now()"
    " AND u.status = 'active'"
)


async def _reset_password(body: ResetPasswordRequest, request: Request) -> Message | JSONResponse:
    link = {"hash": hash_opaque_token(body.token)}
    async with tenant_transaction(request, Auth.PUBLIC) as db:
        row = (await db.session.execute(_RESET_LINK, link)).first()
    if row is None:
        return _error(400, INVALID_RESET)
    problem = password_problem(body.new_password, row.username)
    if problem:
        return _error(400, problem)  # the link stays usable for a better password
    new_hash = await hash_password_async(body.new_password)
    async with tenant_transaction(request, Auth.PUBLIC) as db:
        s = db.session
        await _locked_user(s, row.user_id)
        if (await s.execute(_RESET_LINK, link)).first() is None:  # used or disabled meanwhile
            return _error(400, INVALID_RESET)
        await act_as(s, row.user_id)
        await s.execute(
            text(
                "UPDATE password_reset_tokens SET used_at = now()"
                " WHERE user_id = :uid AND used_at IS NULL"
            ),
            {"uid": row.user_id},
        )
        await _set_password(s, row.user_id, new_hash)
    return Message(detail="password updated")
