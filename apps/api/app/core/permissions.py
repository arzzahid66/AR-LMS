"""Permission catalog and the default system roles (RULES R2.2, R2.3).

The catalog lives in code, not in a table: `<area>.view` / `<area>.manage`, plus
EXTRA_PERMISSIONS. A role is a set of catalog keys; unknown keys are rejected
everywhere. Core areas are always on; module areas only matter while the module is enabled for the
school (the module router guard enforces that).
"""

CORE_AREAS = ("users", "roles", "branches", "sessions", "settings")
# Must match app.modules.REGISTRY keys (a test checks this; core can't import modules).
MODULE_AREAS = ("students", "attendance", "fees", "announcements")
# Permission areas that live inside a module: area -> the module that must be on.
# (`students.*` is both an area and the module key; academics and staff ride on it.)
AREA_MODULE = {"academics": "students", "staff": "students"}
ACTIONS = ("view", "manage")
# Beyond view/manage: fees.reverse undoes money (reverse a payment, void a challan), so it is
# separate from fees.manage, which takes it. Not in the accountant's defaults.
# fees.waive asks for a discount; fees.approve decides one above the limit and sets the limit.
EXTRA_PERMISSIONS = ("fees.reverse", "fees.waive", "fees.approve")

PERMISSIONS: tuple[str, ...] = (
    *(
        f"{area}.{action}"
        for area in (*CORE_AREAS, *MODULE_AREAS, *AREA_MODULE)
        for action in ACTIONS
    ),
    *EXTRA_PERMISSIONS,
)
PERMISSION_SET = frozenset(PERMISSIONS)

# Areas that configure the whole school: needing the permission through an all-branches
# assignment, never a branch-scoped one (a branch user must not edit shared settings).
SCHOOL_WIDE_AREAS = frozenset({"users", "roles", "sessions", "settings"})

ADMIN_KEY = "admin"  # always holds every permission, never editable (R2.2)
PARENT_KEY = "parent"  # never holds a permission: parents read through their guardian links

# key -> (display name, permissions). Seeded per school; all but admin are editable later.
SYSTEM_ROLES: dict[str, tuple[str, tuple[str, ...]]] = {
    "admin": ("Administrator", PERMISSIONS),
    "principal": ("Principal", PERMISSIONS),
    "accountant": (
        "Accountant",
        ("fees.view", "fees.manage", "fees.waive", "students.view", "academics.view"),
    ),
    "teacher": (
        "Teacher",
        ("attendance.view", "attendance.manage", "students.view", "academics.view"),
    ),
    "parent": ("Parent", ()),
    "student": ("Student", ()),
}


def permission_module(key: str) -> str | None:
    """The module a permission depends on (None for core permissions)."""
    area = key.split(".", 1)[0]
    if area in AREA_MODULE:
        return AREA_MODULE[area]
    return area if area in MODULE_AREAS else None


def is_module_permission(key: str) -> bool:
    return permission_module(key) is not None
