"""Settings from environment variables (the root Makefile exports the API's variables)."""

import os
from functools import lru_cache

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

MIN_JWT_SECRET_LENGTH = 32
# A school whose last completed fee check is older than this is never shown as OK (M4).
FEE_CHECK_STALE_HOURS = 48


class Settings(BaseSettings):
    model_config = SettingsConfigDict(extra="ignore")

    # Runtime connection: the non-owner app role (fss_app), via PgBouncer in Docker.
    database_url: SecretStr
    # HS256 signing key for access tokens (JWT_SECRET). Env only; at least 32 characters.
    jwt_secret: SecretStr
    access_token_minutes: int = 15
    refresh_token_days: int = 14
    reset_token_minutes: int = 30  # the DB refuses more than 30
    max_failed_logins: int = 5
    lockout_minutes: int = 15
    # Where this process runs. Defaults to the strictest value; local dev sets APP_ENV=local.
    app_env: str = "production"
    # Local development only: the X-Tenant header (a slug) overrides the Host header.
    # Refused unless APP_ENV=local.
    dev_mode: bool = False
    # Where school logos are served from for PDFs (the web app's origin, e.g. http://web:3000).
    # Unset = PDFs carry the school's name and colours without a logo.
    logo_base_url: str | None = None

    def check_safe_to_start(self) -> None:
        """Refuse to boot with unsafe settings. (Not a pydantic validator: its error would
        echo the raw input, including DATABASE_URL and JWT_SECRET.)"""
        if self.dev_mode and self.app_env != "local":
            raise RuntimeError("DEV_MODE is only allowed with APP_ENV=local; refusing to start")
        if len(self.jwt_secret.get_secret_value()) < MIN_JWT_SECRET_LENGTH:
            raise RuntimeError(
                f"JWT_SECRET must be at least {MIN_JWT_SECRET_LENGTH} characters; refusing to start"
            )
        platform_secret = os.environ.get("PLATFORM_JWT_SECRET")
        if platform_secret and platform_secret == self.jwt_secret.get_secret_value():
            raise RuntimeError("JWT_SECRET must differ from PLATFORM_JWT_SECRET; refusing to start")
        if not 0 < self.reset_token_minutes <= 30:
            raise RuntimeError("RESET_TOKEN_MINUTES must be between 1 and 30")


@lru_cache
def get_settings() -> Settings:
    return Settings()
