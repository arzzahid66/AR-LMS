"""Module registry: every feature module, mounted once by app.main via mount_modules().

Keys match tenant_modules.module_key. Modules import only app.core, never each other.
"""

from app.core.modules import Module
from app.modules import announcements, attendance, fees, students

REGISTRY: tuple[Module, ...] = (
    students.module,
    attendance.module,
    fees.module,
    announcements.module,
)
