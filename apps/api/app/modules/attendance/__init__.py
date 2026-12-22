"""attendance module (real endpoints arrive in M3). Until then one placeholder endpoint shows
that the module is mounted and guarded: 200 when on for the school, 403 when off."""

from fastapi import APIRouter

from app.core.modules import Module

router = APIRouter(tags=["attendance"])


@router.get("")
async def module_info() -> dict[str, str]:
    return {"module": "attendance"}


module = Module(key="attendance", router=router)
