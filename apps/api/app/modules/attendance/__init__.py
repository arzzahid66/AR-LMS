"""attendance module: daily student attendance (marking, office day view, monthly report) and
staff attendance marked by the office. Gated by module `attendance`; permissions
attendance.view / attendance.manage (students), staff.view / staff.manage (staff).

It reads the core academic tables (classes, sections, students, enrollments) with SQL and
imports nothing from the students module, so it keeps working if `students` is switched off.
"""

from typing import Annotated

from fastapi import APIRouter

from app.core.modules import Module
from app.core.rbac import Access, guard
from app.modules.attendance import alerts, alerts_office, leave, parent, records, staff

router = APIRouter(tags=["attendance"])


@router.get("")
async def module_info(_: Annotated[Access, guard("attendance.view")]) -> dict[str, str]:
    return {"module": "attendance"}


router.include_router(records.router)
router.include_router(staff.router)
router.include_router(alerts_office.router)
router.include_router(leave.router)

module = Module(key="attendance", router=router)
# The parent's own view of this module's data: mounted by app.main at /api/v1/parent.
parent_router = parent.router
parent_router.include_router(alerts.parent_router)
parent_router.include_router(leave.parent_router)
