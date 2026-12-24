"""Run the fee integrity check now (the worker runs it nightly).

    python -m scripts.fee_check --all
    python -m scripts.fee_check --school al-noor.localhost      (a school's host or id)

Uses DATABASE_URL (fss_app). Exit code 1 if any school has a mismatch or could not be checked.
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


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the fee integrity check now.")
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--all", action="store_true", help="every school with fees on")
    target.add_argument("--school", help="one school: its host or id")
    outcomes = asyncio.run(run(parser.parse_args().school))
    for o in outcomes:
        print(f"{o.tenant_id} {o.status} mismatches={o.mismatches}")
    if any(o.status in ("mismatch", "failed") for o in outcomes):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
