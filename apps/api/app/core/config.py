"""Settings from environment variables (the root Makefile exports the root .env)."""

from functools import lru_cache
from uuid import UUID

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(extra="ignore")

    # Runtime connection: the non-owner app role (fss_app), via PgBouncer in Docker.
    database_url: SecretStr
    # Where this process runs. Defaults to the strictest value; local dev sets APP_ENV=local.
    app_env: str = "production"
    # Local development only. When on: the X-Tenant header (a slug) overrides the Host header,
    # and requests act as dev_user_id until real auth lands (M1). Refused unless APP_ENV=local.
    dev_mode: bool = False
    dev_user_id: UUID = UUID("00000000-0000-7000-8000-00000000d001")

    def check_safe_to_start(self) -> None:
        """Refuse to boot with dev mode outside local. (Not a pydantic validator: its error
        would echo the raw input, including DATABASE_URL.)"""
        if self.dev_mode and self.app_env != "local":
            raise RuntimeError("DEV_MODE is only allowed with APP_ENV=local; refusing to start")


@lru_cache
def get_settings() -> Settings:
    return Settings()
