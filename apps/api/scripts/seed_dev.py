"""Dev-only seed: the two demo schools from apps/web/mocks/tenants.ts. Idempotent.

Runs as the owner role (MIGRATION_DATABASE_URL), because fss_app cannot write control
tables. Each school is written in its own transaction with its tenant context set, so
RLS (forced, also for the owner) and the audit triggers apply as usual.

    make seed
"""

import asyncio
import json
import os
from typing import Any

from argon2 import PasswordHasher
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.rbac import grant_role, seed_system_roles
from scripts.platform_admin import upsert_super_admin

# Dev super admin for the platform service (port 8001). The TOTP secret is fixed so a dev can
# add it to an authenticator app once, or print a code: `python -m scripts.platform_admin totp`.
DEV_SUPER_EMAIL = "super@fss.localhost"
DEV_SUPER_PASSWORD = "fss-dev-super-2026"  # noqa: S105 (dev-only seed; refused unless APP_ENV=local)
DEV_SUPER_TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"  # noqa: S105 (dev-only)

SEED_USER_ID = "00000000-0000-7000-8000-00000000d001"  # actor stamped on seeded rows

# Dev-only logins, one per default role name, in EACH demo school (roles come in M1 slice 2).
# Same usernames in both schools on purpose: they are different people (R1.6, R2.1).
DEV_PASSWORD = "fss-dev-pass-2026"  # noqa: S105 (dev-only seed; refused unless APP_ENV=local)
# (username, must_change_password, role key, branch: None = all branches, "main" = Main Campus)
DEV_USERS: list[tuple[str, bool, str, str | None]] = [
    ("admin", False, "admin", None),
    ("principal", False, "principal", None),
    ("accountant", False, "accountant", None),
    ("accountant-main", False, "accountant", "main"),  # sees only Main Campus
    ("teacher", True, "teacher", None),  # must change the password on first login
    ("parent", False, "parent", None),
]

# Sample feature flags (global). New flags start "off" (RULES R9.4).
FLAGS = [
    ("attendance_qr", "off", "QR / ID-card attendance (sample flag, off for everyone)"),
    ("dashboard_v2", "pilot", "New admin dashboard (sample flag, pilot: al-noor)"),
]

SCHOOLS: list[dict[str, Any]] = [
    {
        "id": "6b1d2c1e-0000-4000-8000-000000000001",
        "slug": "al-noor",
        "name": "Al-Noor Public School",
        "status": "active",
        "branding": ("Al-Noor", "/mock/logos/al-noor.svg", "#15803d", "#ffffff", True),
        "modules": [
            ("students", True, {"students_cap": 1500}),
            ("attendance", True, {}),
            ("fees", True, {}),
            ("announcements", False, {}),
        ],
        "pilot_flags": ["dashboard_v2"],
        "branches": [
            ("6b1d2c1e-0000-4000-8000-0000000001b1", "Main Campus", "Model Town, Lahore", True),
            ("6b1d2c1e-0000-4000-8000-0000000001b2", "Girls Campus", "Johar Town, Lahore", False),
        ],
    },
    {
        "id": "6b1d2c1e-0000-4000-8000-000000000002",
        "slug": "city-grammar",
        "name": "City Grammar School",
        "status": "trial",
        "branding": (
            "City Grammar",
            "/mock/logos/city-grammar.svg",
            "#1d4ed8",
            "#ffffff",
            False,
        ),
        "modules": [
            ("students", True, {"students_cap": 1000}),
            ("attendance", True, {}),
            ("fees", False, {}),
            ("announcements", True, {}),
        ],
        "pilot_flags": [],
        "branches": [
            (
                "6b1d2c1e-0000-4000-8000-0000000002b1",
                "Main Campus",
                "Satellite Town, Rawalpindi",
                True,
            ),
            ("6b1d2c1e-0000-4000-8000-0000000002b2", "Junior Section", "Saddar, Rawalpindi", False),
        ],
    },
]


async def main() -> None:
    if os.environ.get("APP_ENV") != "local":
        raise SystemExit("refusing to seed: dev seed (known passwords) needs APP_ENV=local")
    url = os.environ.get("MIGRATION_DATABASE_URL", "")
    if not url:
        raise SystemExit("MIGRATION_DATABASE_URL is not set (owner role connection)")
    engine = create_async_engine(url)
    hasher = PasswordHasher()  # argon2id, same defaults as app.core.passwords
    try:
        async with engine.begin() as conn:
            await conn.execute(
                text("SELECT set_config('app.user_id', :uid, true)"), {"uid": SEED_USER_ID}
            )
            for key, stage, description in FLAGS:
                await conn.execute(
                    text(
                        "INSERT INTO feature_flags (key, stage, description)"
                        " VALUES (:key, :stage, :description) ON CONFLICT DO NOTHING"
                    ),
                    {"key": key, "stage": stage, "description": description},
                )
        async with engine.begin() as conn:
            if await upsert_super_admin(
                conn, DEV_SUPER_EMAIL, DEV_SUPER_PASSWORD, DEV_SUPER_TOTP_SECRET
            ):
                print(f"seeded super admin {DEV_SUPER_EMAIL}")
        for school in SCHOOLS:
            async with engine.begin() as conn:
                await conn.execute(
                    text(
                        "SELECT set_config('app.tenant_id', :tid, true),"
                        " set_config('app.user_id', :uid, true)"
                    ),
                    {"tid": school["id"], "uid": SEED_USER_ID},
                )
                await conn.execute(
                    text(
                        "INSERT INTO tenants (id, slug, name, status)"
                        " VALUES (:id, :slug, :name, :status) ON CONFLICT DO NOTHING"
                    ),
                    {k: school[k] for k in ("id", "slug", "name", "status")},
                )
                await conn.execute(
                    text(
                        "INSERT INTO tenant_domains (tenant_id, host, is_primary)"
                        " VALUES (:tid, :host, true) ON CONFLICT DO NOTHING"
                    ),
                    {"tid": school["id"], "host": f"{school['slug']}.localhost"},
                )
                short, logo, primary, fg, powered = school["branding"]
                await conn.execute(
                    text(
                        "INSERT INTO tenant_branding (tenant_id, short_name, logo_key,"
                        " primary_color, primary_foreground_color, show_powered_by)"
                        " VALUES (:tid, :short, :logo, :primary, :fg, :powered)"
                        " ON CONFLICT DO NOTHING"
                    ),
                    {
                        "tid": school["id"],
                        "short": short,
                        "logo": logo,
                        "primary": primary,
                        "fg": fg,
                        "powered": powered,
                    },
                )
                for key, enabled, limits in school["modules"]:
                    await conn.execute(
                        text(
                            "INSERT INTO tenant_modules (tenant_id, module_key, enabled, limits)"
                            " VALUES (:tid, :key, :enabled, CAST(:limits AS jsonb))"
                            " ON CONFLICT DO NOTHING"
                        ),
                        {
                            "tid": school["id"],
                            "key": key,
                            "enabled": enabled,
                            "limits": json.dumps(limits),
                        },
                    )
                for branch_id, name, address, is_main in school["branches"]:
                    await conn.execute(
                        text(
                            "INSERT INTO branches (tenant_id, id, name, address, is_main)"
                            " VALUES (:tid, :id, :name, :address, :is_main)"
                            " ON CONFLICT DO NOTHING"
                        ),
                        {
                            "tid": school["id"],
                            "id": branch_id,
                            "name": name,
                            "address": address,
                            "is_main": is_main,
                        },
                    )
                for flag_key in school["pilot_flags"]:
                    await conn.execute(
                        text(
                            "INSERT INTO feature_flag_tenants (tenant_id, flag_key)"
                            " VALUES (:tid, :key) ON CONFLICT DO NOTHING"
                        ),
                        {"tid": school["id"], "key": flag_key},
                    )
                await seed_system_roles(conn)
                for username, must_change, role_key, scope in DEV_USERS:
                    await conn.execute(
                        text(
                            "INSERT INTO users (username, password_hash, must_change_password)"
                            " VALUES (:username, :hash, :must_change) ON CONFLICT DO NOTHING"
                        ),
                        {
                            "username": username,
                            "hash": hasher.hash(DEV_PASSWORD),
                            "must_change": must_change,
                        },
                    )
                    user_id = (
                        await conn.execute(
                            text("SELECT id FROM users WHERE lower(username) = :u"),
                            {"u": username},
                        )
                    ).scalar_one()
                    branch_id = school["branches"][0][0] if scope == "main" else None
                    await grant_role(conn, user_id, role_key, branch_id)
            print(f"seeded {school['slug']} ({school['slug']}.localhost)")
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
