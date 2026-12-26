"""A phone number or CNIC in one comparable form (digits only). "" means no usable value
and must never match anything. Compared inside one school only (RULES R1.6)."""

import unicodedata


def phone_key(value: str | None) -> str:
    """Digits only; +92 / 0092 / 92 become the leading 0."""
    digits = "".join(str(unicodedata.digit(c)) for c in value or "" if c.isdigit())
    for prefix in ("0092", "92"):
        if digits.startswith(prefix) and len(digits) == len(prefix) + 10:
            return "0" + digits[len(prefix) :]
    return digits


def cnic_key(value: str | None) -> str:
    digits = "".join(str(unicodedata.digit(c)) for c in value or "" if c.isdigit())
    return digits if len(digits) == 13 and len(set(digits)) > 1 else ""
