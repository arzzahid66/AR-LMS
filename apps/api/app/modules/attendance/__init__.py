"""attendance module: daily student attendance (marking, office day view, monthly report).
Gated by module `attendance`; permissions attendance.view / attendance.manage.

It reads the core academic tables (classes, sections, students, enrollments) with SQL and
imports nothing from the students module, so it keeps working if `students` is switched off.
"""

from typing import Annotated

from fastapi import APIRouter

from app.core.modules import Module
from app.core.rbac import Access, guard
from app.modules.attendance import records

router = APIRouter(tags=["attendance"])


@router.get("")
async def module_info(_: Annotated[Access, guard("attendance.view")]) -> dict[str, str]:
    return {"module": "attendance"}


router.include_router(records.router)

module = Module(key="attendance", router=router)
