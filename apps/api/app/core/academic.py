"""Limits on academic sessions, shared by the core API and the modules that walk a session."""

from datetime import date

MAX_SESSION_MONTHS = 24


def session_too_long(starts_on: date, ends_on: date) -> bool:
    """Longer than MAX_SESSION_MONTHS (both days included)."""
    months = (ends_on.year - starts_on.year) * 12 + ends_on.month - starts_on.month
    return months > MAX_SESSION_MONTHS or (
        months == MAX_SESSION_MONTHS and ends_on.day >= starts_on.day
    )
