"""Run the fee integrity check now (the worker runs it nightly).

    python -m scripts.fee_check --all
    python -m scripts.fee_check --school al-noor.localhost      (a school's host or id)

Uses DATABASE_URL (fss_app). Exit code: 0 checked and fine; 1 a mismatch or a failed check;
3 not checked (another run holds the school, or --school has the fees module off).
"""

import argparse
import asyncio
import os
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.db import create_engine
from app.modules.fees.integrity import Outcome, check_all, check_school


async def _resolve(engine: AsyncEngine, school: str) -> UUID:
    async with engine.begin() as conn:
        try:
            tenant_id = UUID(school)
        except ValueError:
            row = await conn.execute(
                text("SELECT tenant_id FROM resolve_tenant(:h)"), {"h": school}
            )
        else:
            row = await conn.execute(
                text("SELECT i FROM fee_check_school_ids() AS i WHERE i = :t"), {"t": tenant_id}
            )
        found: UUID | None = row.scalar_one_or_none()
    if found is None:
        raise SystemExit(f"no such school: {school}")
    return found


async def run(school: str | None) -> list[Outcome]:
    url = os.environ.get("DATABASE_URL", "")
    if not url:
        raise SystemExit("DATABASE_URL is not set")
    engine = create_engine(url)
    try:
        if school is None:
            return await check_all(engine)
        return [await check_school(engine, await _resolve(engine, school))]
    finally:
        await engine.dispose()


def exit_code(outcomes: list[Outcome], one_school: bool) -> int:
    seen = {o.status for o in outcomes}
    if seen & {"mismatch", "failed"}:
        return 1
    # with --all, schools without the module are expected to be skipped
    return 3 if "busy" in seen or (one_school and "off" in seen) else 0


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the fee integrity check now.")
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--all", action="store_true", help="every school with fees on")
    target.add_argument("--school", help="one school: its host or id")
    school = parser.parse_args().school
    outcomes = asyncio.run(run(school))
    for o in outcomes:
        print(f"{o.tenant_id} {o.status} mismatches={o.mismatches}")
    raise SystemExit(exit_code(outcomes, school is not None))


if __name__ == "__main__":
    main()
