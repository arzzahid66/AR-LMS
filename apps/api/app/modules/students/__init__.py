"""students module (real endpoints arrive in M2). Until then one placeholder endpoint shows
that the module is mounted and guarded: 200 when on for the school, 403 when off."""

from typing import Annotated

from fastapi import APIRouter

from app.core.modules import Module
from app.core.rbac import Access, guard

router = APIRouter(tags=["students"])


@router.get("")
async def module_info(_: Annotated[Access, guard("students.view")]) -> dict[str, str]:
    return {"module": "students"}


module = Module(key="students", router=router)
