"""Settings of the platform service (its own variables; the school API's are not needed)."""

import os
from functools import lru_cache

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

MIN_SECRET_LENGTH = 32


class PlatformSettings(BaseSettings):
    model_config = SettingsConfigDict(extra="ignore")

    # fss_platform connection (BYPASSRLS, limited grants), straight to Postgres.
    platform_database_url: SecretStr
    # HS256 key for platform tokens; must differ from the school API's JWT_SECRET.
    platform_jwt_secret: SecretStr
    access_token_minutes: int = 30
    challenge_token_minutes: int = 5  # password step -> TOTP step
    max_failed_logins: int = 5
    lockout_minutes: int = 15
    app_env: str = "production"
    # New schools get "<slug>.<base domain>" unless a host is given.
    school_base_domain: str = "localhost"
    # The platform console's own host; refused as a school host (with the reserved names).
    platform_host: str = ""

    def check_safe_to_start(self) -> None:
        secret = self.platform_jwt_secret.get_secret_value()
        if len(secret) < MIN_SECRET_LENGTH:
            raise RuntimeError(
                f"PLATFORM_JWT_SECRET must be at least {MIN_SECRET_LENGTH} characters"
            )
        # The env var is compared directly, so the check never silently skips.
        if secret == os.environ.get("JWT_SECRET"):
            raise RuntimeError("PLATFORM_JWT_SECRET must differ from JWT_SECRET; refusing to start")
        from app.core.config import Settings  # noqa: PLC0415

        try:
            school_secret = Settings().jwt_secret.get_secret_value()
        except Exception:  # noqa: BLE001  (the school API's settings are optional here)
            return
        if secret == school_secret:
            raise RuntimeError("PLATFORM_JWT_SECRET must differ from JWT_SECRET; refusing to start")


@lru_cache
def get_platform_settings() -> PlatformSettings:
    return PlatformSettings()
