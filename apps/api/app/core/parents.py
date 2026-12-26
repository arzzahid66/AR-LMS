"""The parent portal's shared rules: its flag and the "is this my child" check.

Every module serves its own `/api/v1/parent/...` routes (mounted by app.main behind the module
and this flag); all of them that name a child take it through `MyChild`.
"""

from typing import Annotated
from uuid import UUID

from fastapi import Depends, Response
from sqlalchemy import text

from app.core.rbac import Access, not_found, require_parent
from app.core.tenancy import CurrentTenantDB

FLAG = "parent_portal"


def no_store(response: Response) -> None:
    """A child's records stay out of browser and proxy caches."""
    response.headers["Cache-Control"] = "no-store"


async def require_child(
    student_id: UUID, db: CurrentTenantDB, _: Annotated[Access, Depends(require_parent)]
) -> UUID:
    """404 unless the student is linked to one of the caller's guardian rows. Read on every
    request: a removed link hides the child at once."""
    linked = await db.session.execute(
        text(
            "SELECT 1 FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id"
            " WHERE sg.student_id = :s AND g.user_id = :me LIMIT 1"
        ),
        {"s": student_id, "me": db.user_id},
    )
    if linked.first() is None:
        raise not_found("child")
    return student_id


require_child.parent_only = True  # type: ignore[attr-defined]  # route-coverage test

MyChild = Annotated[UUID, Depends(require_child)]
