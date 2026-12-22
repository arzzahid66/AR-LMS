"""Settings from environment variables (the root Makefile exports the root .env)."""

from functools import lru_cache

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(extra="ignore")

    # Runtime connection: the non-owner app role (fss_app), via PgBouncer in Docker.
    database_url: str = Field(min_length=1)


@lru_cache
def get_settings() -> Settings:
    return Settings()
