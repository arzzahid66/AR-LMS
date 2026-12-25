"""students module: academics structure (classes, sections, subjects), students with their
guardians and families, enrollment, CSV import and basic staff. Gated by module `students`;
permission areas students.*, academics.*, staff.*."""

from app.core.modules import Module
from app.modules.students import academics, imports, people, staff

router = people.router  # owns the empty path (list/create) and the static /families, /guardians
# Order matters: `/{student_id}` routes go last so they never shadow the static paths.
router.include_router(academics.router)
router.include_router(staff.router)
router.include_router(imports.router)
router.include_router(people.item_router)

module = Module(key="students", router=router)
