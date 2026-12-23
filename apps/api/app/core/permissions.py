"""Permission catalog and the default system roles (RULES R2.2, R2.3).

The catalog lives in code, not in a table: `<area>.view` / `<area>.manage`. A role is a set of
catalog keys; unknown keys are rejected everywhere. Core areas are always on; module areas
only matter while the module is enabled for the school (the module router guard enforces that).
"""

CORE_AREAS = ("users", "roles", "branches", "sessions", "settings")
# Must match app.modules.REGISTRY keys (a test checks this; core can't import modules).
MODULE_AREAS = ("students", "attendance", "fees", "announcements")
ACTIONS = ("view", "manage")

PERMISSIONS: tuple[str, ...] = tuple(
    f"{area}.{action}" for area in (*CORE_AREAS, *MODULE_AREAS) for action in ACTIONS
)
PERMISSION_SET = frozenset(PERMISSIONS)

# Areas that configure the whole school: needing the permission through an all-branches
# assignment, never a branch-scoped one (a branch user must not edit shared settings).
SCHOOL_WIDE_AREAS = frozenset({"users", "roles", "sessions", "settings"})

ADMIN_KEY = "admin"  # always holds every permission, never editable (R2.2)

# key -> (display name, permissions). Seeded per school; all but admin are editable later.
SYSTEM_ROLES: dict[str, tuple[str, tuple[str, ...]]] = {
    "admin": ("Administrator", PERMISSIONS),
    "principal": ("Principal", PERMISSIONS),
    "accountant": ("Accountant", ("fees.view", "fees.manage", "students.view")),
    "teacher": ("Teacher", ("attendance.view", "attendance.manage", "students.view")),
    "parent": ("Parent", ()),
    "student": ("Student", ()),
}


def is_module_permission(key: str) -> bool:
    return key.split(".", 1)[0] in MODULE_AREAS
