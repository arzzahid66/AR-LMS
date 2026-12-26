"""Background worker: `arq app.worker.WorkerSettings` (its own process, never part of the API).

Every 30 seconds it sends the attendance alerts that are due (Web Push; needs VAPID_PRIVATE_KEY
and VAPID_SUBJECT, which only this process has). Two nightly jobs: the fee integrity check, and a
cleanup (student uploads nobody imported within 7 days, alert rows older than 90 days).
It connects as fss_app only (DATABASE_URL) and needs no JWT
secret. Arq does not catch up a run missed while the worker was down; the school then shows when
it was last checked.
"""

import json
from typing import Any
from zoneinfo import ZoneInfo

from arq import cron
from arq.connections import RedisSettings
from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.core.db import create_engine
from app.modules.attendance.alerts import deliver_all, purge_old
from app.modules.fees.integrity import check_all
from app.modules.students.imports import purge_expired


class JobSettings(BaseSettings):
    model_config = SettingsConfigDict(extra="ignore", hide_input_in_errors=True)

    database_url: SecretStr
    redis_url: SecretStr = SecretStr("redis://localhost:6379/0")
    fee_check_hour: int = Field(default=2, ge=0, le=23)  # o'clock, Asia/Karachi


settings = JobSettings()


def pack_job(data: dict[str, Any]) -> bytes:
    """JSON, never Arq's default pickle: whoever can write to Redis must not be able to run code
    here. default=str: a failed job's result is an exception."""
    return json.dumps(data, default=str).encode()


async def startup(ctx: dict[Any, Any]) -> None:
    ctx["engine"] = create_engine(settings.database_url.get_secret_value())


async def shutdown(ctx: dict[Any, Any]) -> None:
    await ctx["engine"].dispose()


async def fee_integrity_check(ctx: dict[Any, Any]) -> dict[str, int]:
    outcomes = await check_all(ctx["engine"])
    result: dict[str, int] = {}
    for outcome in outcomes:
        result[outcome.status] = result.get(outcome.status, 0) + 1
    return result  # arq logs it: schools per status


async def student_import_cleanup(ctx: dict[Any, Any]) -> dict[str, int]:
    """The nightly cleanup."""
    return {
        "imports": await purge_expired(ctx["engine"]),
        "alerts": await purge_old(ctx["engine"]),
    }


async def attendance_alerts(ctx: dict[Any, Any]) -> dict[str, int]:
    return await deliver_all(ctx["engine"])


class WorkerSettings:
    # cron jobs are unique per scheduled time, so two workers do not both run it
    cron_jobs = [
        cron(attendance_alerts, second={0, 30}, timeout=600, max_tries=1),
        cron(fee_integrity_check, hour=settings.fee_check_hour, minute=0, timeout=3600),
        cron(student_import_cleanup, hour=settings.fee_check_hour, minute=30, timeout=600),
    ]
    timezone = ZoneInfo("Asia/Karachi")
    redis_settings = RedisSettings.from_dsn(settings.redis_url.get_secret_value())
    job_serializer = pack_job
    job_deserializer = json.loads
    on_startup = startup
    on_shutdown = shutdown
    health_check_interval = 60  # for `arq --check`
