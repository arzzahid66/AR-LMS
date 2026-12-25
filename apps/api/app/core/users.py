"""User-account operations shared by auth and the modules that manage logins."""

from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


async def revoke_refresh_tokens(s: AsyncSession, user_id: UUID) -> None:
    await s.execute(
        text(
            "UPDATE refresh_tokens SET revoked_at = now()"
            " WHERE user_id = :uid AND revoked_at IS NULL"
        ),
        {"uid": user_id},
    )
