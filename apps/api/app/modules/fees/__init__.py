"""fees module: fee heads and class fees, monthly challans, counter collection, reversal,
student fee history, defaulters and reports. Gated by module `fees`; permissions fees.view /
fees.manage / fees.reverse. A student belongs to the caller's scope by their branch.

The ledger rules are enforced by the database too (migration 0010). It reads the core academic
tables with SQL and imports nothing from the students module.
"""

from typing import Annotated

from fastapi import APIRouter

from app.core.modules import Module
from app.core.rbac import Access, guard
from app.modules.fees import challans, payments, reports, setup

router = APIRouter(tags=["fees"])


@router.get("")
async def module_info(_: Annotated[Access, guard("fees.view")]) -> dict[str, str]:
    return {"module": "fees"}


router.include_router(setup.router)
router.include_router(challans.router)
router.include_router(payments.router)
router.include_router(reports.router)

module = Module(key="fees", router=router)
