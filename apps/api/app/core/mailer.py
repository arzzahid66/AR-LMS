"""Outgoing messages (password reset links for now).

APP_ENV=local: the link is written to the API log (dev only, includes the token).
Anywhere else: a stub that records the request without the token; a real email/SMS
provider is plugged in later.
"""

import logging
from typing import Protocol
from uuid import UUID

from app.core.config import get_settings

logger = logging.getLogger("app.mailer")

RESET_PATH = "/reset-password?token="


class Mailer(Protocol):
    def send_password_reset(self, tenant_id: UUID, user_id: UUID, token: str) -> None: ...


class DevLogMailer:
    def send_password_reset(self, tenant_id: UUID, user_id: UUID, token: str) -> None:
        logger.warning(
            "DEV MAIL (local only): password reset for user %s of school %s: %s%s",
            user_id,
            tenant_id,
            RESET_PATH,
            token,
        )


class NotConfiguredMailer:
    def send_password_reset(self, tenant_id: UUID, user_id: UUID, token: str) -> None:
        logger.warning(
            "password reset requested for user %s of school %s, but no mail provider is configured",
            user_id,
            tenant_id,
        )


def get_mailer() -> Mailer:
    """FastAPI dependency (tests override it to capture links)."""
    return DevLogMailer() if get_settings().app_env == "local" else NotConfiguredMailer()
