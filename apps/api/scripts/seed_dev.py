"""Dev-only seed: the two demo schools from apps/web/mocks/tenants.ts. Idempotent.

Runs as the owner role (MIGRATION_DATABASE_URL), because fss_app cannot write control
tables. Each school is written in its own transaction with its tenant context set, so
RLS (forced, also for the owner) and the audit triggers apply as usual.

    make seed
"""

import asyncio
import json
import os
from datetime import date, datetime, time, timedelta, timezone
from typing import Any
from uuid import uuid4

from argon2 import PasswordHasher
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.rbac import grant_role, seed_system_roles
from app.modules.fees.challans import GenerateRequest, generate
from app.modules.fees.common import challans, school_today
from app.modules.fees.payments import PaymentCreate, collect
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
    ("parent_portal", "pilot", "Parent logins and the parent portal"),
]

SCHOOLS: list[dict[str, Any]] = [
    {
        "id": "6b1d2c1e-0000-4000-8000-000000000001",
        "slug": "al-noor",
        "name": "Al-Noor Public School",
        "status": "active",
        "branding": ("Al-Noor", "/mock/logos/al-noor.png", "#15803d", "#ffffff", True),
        "modules": [
            ("students", True, {"students_cap": 1500}),
            ("attendance", True, {}),
            ("fees", True, {}),
            ("announcements", False, {}),
        ],
        "pilot_flags": ["dashboard_v2", "parent_portal"],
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
            "/mock/logos/city-grammar.png",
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
        "pilot_flags": ["parent_portal"],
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


BOYS = [
    "Ahmed",
    "Ali",
    "Hamza",
    "Usman",
    "Bilal",
    "Hassan",
    "Zain",
    "Faizan",
    "Talha",
    "Saad",
    "Omar",
    "Ibrahim",
    "Danish",
    "Arslan",
    "Haris",
]
GIRLS = [
    "Ayesha",
    "Fatima",
    "Zainab",
    "Maryam",
    "Hira",
    "Sana",
    "Amna",
    "Noor",
    "Iqra",
    "Mehwish",
    "Laiba",
    "Areeba",
    "Khadija",
    "Rabia",
    "Sidra",
]
FATHERS = [
    "Muhammad Aslam",
    "Imran Khan",
    "Tariq Mehmood",
    "Shahid Iqbal",
    "Naveed Akhtar",
    "Rashid Ali",
    "Kamran Butt",
    "Zafar Hussain",
    "Asif Raza",
    "Javed Ahmad",
    "Khalid Mahmood",
    "Irfan Malik",
    "Waseem Abbas",
    "Sajid Hussain",
    "Nadeem Qureshi",
]
SURNAMES = [
    "Aslam",
    "Khan",
    "Mehmood",
    "Iqbal",
    "Akhtar",
    "Ali",
    "Butt",
    "Hussain",
    "Raza",
    "Ahmad",
    "Mahmood",
    "Malik",
    "Abbas",
    "Hussain",
    "Qureshi",
]
SUBJECTS = [
    ("English", "ENG"),
    ("Urdu", "URD"),
    ("Mathematics", "MTH"),
    ("Science", "SCI"),
    ("Islamiyat", "ISL"),
    ("Social Studies", "SST"),
]


async def seed_academics(conn: Any, branch_id: str) -> None:
    """Demo academics for al-noor (Main Campus): 2 classes x 2 sections, 30 students with
    guardians (some siblings share a family) and a class teacher linked to the `teacher`
    login. Skipped when the school already has students (idempotent)."""
    if (await conn.execute(text("SELECT count(*) FROM students"))).scalar_one():
        return
    session_id = (
        await conn.execute(text("SELECT id FROM academic_sessions WHERE is_current"))
    ).scalar_one()
    for name, code in SUBJECTS:
        await conn.execute(
            text("INSERT INTO subjects (name, code) VALUES (:n, :c) ON CONFLICT DO NOTHING"),
            {"n": name, "c": code},
        )
    teacher_user = (
        await conn.execute(text("SELECT id FROM users WHERE lower(username) = 'teacher'"))
    ).scalar_one()
    staff_rows = [
        ("EMP-0001", "Nadia Iqbal", "Class Teacher", "0300-5551001", teacher_user),
        ("EMP-0002", "Farhan Siddiqui", "Class Teacher", "0301-5551002", None),
        ("EMP-0003", "Saima Rehman", "Subject Teacher", "0302-5551003", None),
    ]
    staff_ids = []
    for no, name, designation, phone, user_id in staff_rows:
        staff_ids.append(
            (
                await conn.execute(
                    text(
                        "INSERT INTO staff (user_id, branch_id, employee_no, name, designation,"
                        " phone, joined_on) VALUES (:u, :b, :no, :n, :d, :p, '2024-04-01')"
                        " RETURNING id"
                    ),
                    {
                        "u": user_id,
                        "b": branch_id,
                        "no": no,
                        "n": name,
                        "d": designation,
                        "p": phone,
                    },
                )
            ).scalar_one()
        )
    sections: list[Any] = []  # (section_id, name)
    for order, class_name in ((5, "Grade 5"), (6, "Grade 6")):
        class_id = (
            await conn.execute(
                text(
                    "INSERT INTO classes (branch_id, name, level_order) VALUES (:b, :n, :o)"
                    " RETURNING id"
                ),
                {"b": branch_id, "n": class_name, "o": order},
            )
        ).scalar_one()
        await conn.execute(
            text("INSERT INTO class_subjects (class_id, subject_id) SELECT :c, id FROM subjects"),
            {"c": class_id},
        )
        for sec_name in ("A", "B"):
            teacher = staff_ids[len(sections)] if len(sections) < 2 else None
            section_id = (
                await conn.execute(
                    text(
                        "INSERT INTO sections (class_id, name, capacity, class_teacher_id)"
                        " VALUES (:c, :n, 40, :t) RETURNING id"
                    ),
                    {"c": class_id, "n": sec_name, "t": teacher},
                )
            ).scalar_one()
            sections.append((section_id, sec_name))
    family_ids: list[str] = []
    rolls: dict[Any, int] = dict.fromkeys([sid for sid, _ in sections], 0)
    for i in range(30):
        # every 5th student is the younger sibling of the previous one (same family)
        sibling = i % 5 == 4
        girl = i % 2 == 1
        if not sibling:
            n = len(family_ids) + 1
            fam_phone = f"03{(i % 4) + 0}{i % 10}-55{i:05d}"
            family_id = (
                await conn.execute(
                    text(
                        "INSERT INTO families (family_no, primary_phone, address)"
                        " VALUES (:no, :p, :a) RETURNING id"
                    ),
                    {
                        "no": f"FAM-{n:05d}",
                        "p": fam_phone,
                        "a": f"House {10 + i}, Model Town, Lahore",
                    },
                )
            ).scalar_one()
            family_ids.append(family_id)
            father = FATHERS[(n - 1) % len(FATHERS)]
            guardians: list[tuple[str, str, str, str | None, bool]] = [
                (father.split(" ", 1)[0], father.split(" ", 1)[1], "father", fam_phone, True),
                (GIRLS[(n + 3) % len(GIRLS)], father.split(" ", 1)[1], "mother", None, False),
            ]
            for g_first, g_last, relation, g_phone, _primary in guardians:
                await conn.execute(
                    text(
                        "INSERT INTO guardians (family_id, first_name, last_name, relation,"
                        " phone) VALUES (:f, :fn, :ln, :r, :p)"
                    ),
                    {
                        "f": family_id,
                        "fn": g_first,
                        "ln": g_last,
                        "r": relation,
                        "p": g_phone,
                    },
                )
        else:
            family_id = family_ids[-1]
        surname = SURNAMES[(len(family_ids) - 1) % len(SURNAMES)]
        given_name = (GIRLS if girl else BOYS)[i % 15]
        section_id = sections[i % 4][0]
        student_id = (
            await conn.execute(
                text(
                    "INSERT INTO students (branch_id, admission_no, family_id, first_name,"
                    " last_name, dob, gender, religion, nationality, admitted_on)"
                    " VALUES (:b, :no, :f, :fn, :ln, :dob, :g, 'Islam', 'Pakistani', '2024-04-01')"
                    " RETURNING id"
                ),
                {
                    "b": branch_id,
                    "no": f"STU-{i + 1:06d}",
                    "f": family_id,
                    "fn": given_name,
                    "ln": surname,
                    "dob": date(2014 - (i % 2), (i % 12) + 1, (i % 27) + 1),
                    "g": "female" if girl else "male",
                },
            )
        ).scalar_one()
        links = await conn.execute(
            text("SELECT id FROM guardians WHERE family_id = :f ORDER BY id"), {"f": family_id}
        )
        for j, (gid,) in enumerate(links):
            await conn.execute(
                text(
                    "INSERT INTO student_guardians (student_id, guardian_id, is_primary)"
                    " VALUES (:s, :g, :p)"
                ),
                {"s": student_id, "g": gid, "p": j == 0},
            )
        rolls[section_id] += 1
        await conn.execute(
            text(
                "INSERT INTO enrollments (student_id, session_id, section_id, roll_no)"
                " VALUES (:s, :a, :sec, :r)"
            ),
            {"s": student_id, "a": session_id, "sec": section_id, "r": rolls[section_id]},
        )
    for key, last in (("admission", 30), ("family", len(family_ids)), ("employee", 3)):
        await conn.execute(
            text(
                "INSERT INTO number_sequences (key, last_value) VALUES (:k, :v)"
                " ON CONFLICT (tenant_id, key) DO UPDATE SET last_value = :v"
            ),
            {"k": key, "v": last},
        )


async def seed_attendance(conn: Any) -> None:
    """About two weeks of past attendance (Sundays skipped) for the demo students; today stays
    unmarked. Skipped when the school has any attendance already (idempotent)."""
    if (await conn.execute(text("SELECT count(*) FROM student_attendance"))).scalar_one():
        return
    await conn.execute(
        text(
            "INSERT INTO student_attendance"
            " (enrollment_id, section_id, date, status, marked_by, marked_at)"
            " SELECT e.id, e.section_id, d.day,"
            # deterministic mix per student and day: ~86% present
            "   CASE WHEN h.n < 6 THEN 'A' WHEN h.n < 10 THEN 'L' WHEN h.n < 12 THEN 'LV'"
            "     WHEN h.n < 14 THEN 'HD' ELSE 'P' END,"
            "   coalesce(s.user_id, adm.id), (d.day + time '08:15') AT TIME ZONE t.timezone"
            " FROM tenants t"
            " JOIN academic_sessions a ON a.is_current"
            " JOIN enrollments e ON e.session_id = a.id AND e.status = 'enrolled'"
            " JOIN students st ON st.id = e.student_id AND st.status = 'active'"
            " JOIN sections sec ON sec.id = e.section_id"
            " LEFT JOIN staff s ON s.id = sec.class_teacher_id"
            " JOIN users adm ON lower(adm.username) = 'admin'"
            " CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE t.timezone)::date - i AS day"
            "   FROM generate_series(1, 14) AS i) d"
            " CROSS JOIN LATERAL (SELECT mod(abs(hashtext("
            "   st.admission_no || d.day::text)::bigint), 100) AS n) h"
            " WHERE extract(isodow FROM d.day) <> 7 AND d.day BETWEEN a.starts_on AND a.ends_on"
            # explicit: the owner role can read every school's `tenants` row
            " AND t.id = nullif(current_setting('app.tenant_id', true), '')::uuid"
        )
    )


# (name, kind, frequency, paisa per class: Grade 5, Grade 6)
FEE_HEADS = [
    ("Tuition Fee", "primary", "monthly", 350_000, 400_000),
    ("Exam Fee", "primary", "annual", 100_000, 120_000),
    ("Admission Fee", "additional", "one_time", 500_000, 500_000),
]


async def seed_fees(conn: Any) -> None:
    """Fee heads, class fees and the challans of the last two months (not the current one),
    paid in full, in part or not at all. Uses the module's own generate and collect, so the
    ledger rules apply. Skipped when the school already has fee heads (idempotent)."""
    if (await conn.execute(text("SELECT count(*) FROM fee_heads"))).scalar_one():
        return
    session = (
        await conn.execute(text("SELECT id, starts_on FROM academic_sessions WHERE is_current"))
    ).first()
    classes = (
        await conn.execute(
            text("SELECT id FROM classes WHERE name IN ('Grade 5', 'Grade 6') ORDER BY name")
        )
    ).scalars()
    class_ids = list(classes)
    if session is None or not class_ids:
        return
    heads: dict[str, Any] = {}
    for name, kind, frequency, *amounts in FEE_HEADS:
        heads[name] = (
            await conn.execute(
                text(
                    "INSERT INTO fee_heads (name, kind, frequency) VALUES (:n, :k, :f) RETURNING id"
                ),
                {"n": name, "k": kind, "f": frequency},
            )
        ).scalar_one()
        for class_id, amount in zip(class_ids, amounts, strict=False):
            await conn.execute(
                text(
                    "INSERT INTO fee_structures (session_id, class_id, fee_head_id, amount_minor)"
                    " VALUES (:s, :c, :h, :a)"
                ),
                {"s": session.id, "c": class_id, "h": heads[name], "a": amount},
            )
    accountant = (
        await conn.execute(text("SELECT id FROM users WHERE lower(username) = 'accountant'"))
    ).scalar_one()
    today = await school_today(conn)
    last = today.replace(day=1) - timedelta(days=1)
    months = [(last.replace(day=1) - timedelta(days=1)).replace(day=1), last.replace(day=1)]
    months = [m for m in months if m >= session.starts_on.replace(day=1)]
    for n, month in enumerate(months):
        for class_id in class_ids:
            body = GenerateRequest(
                class_id=class_id,
                period=f"{month:%Y-%m}",
                due_date=month.replace(day=10),
                extra_head_ids=[heads["Exam Fee"]] if n == 0 else [],
            )
            await generate(conn, body, issue_date=month)

    students = (
        await conn.execute(
            text(
                "SELECT id FROM students WHERE id IN (SELECT student_id FROM fee_challans)"
                " ORDER BY admission_no"
            )
        )
    ).scalars()
    zone = timezone(timedelta(hours=5))  # Pakistan; fixed, so no tz database is needed
    for i, student_id in enumerate(list(students)):
        owed = sorted(
            (await challans(conn, today, None, student=student_id)).items, key=lambda c: c.period
        )
        due = [c.total_minor for c in owed]
        # per 10 students: 5 paid up, 1 the older month only, 1 older plus half the newer,
        # 2 half of the older month, 1 nothing
        share = i % 10
        if share < 5:
            amounts = due
        elif share < 7:
            amounts = due[:1] + ([due[1] // 2] if share == 6 and len(due) > 1 else [])
        else:
            amounts = [due[0] // 2] if share < 9 else []
        for challan, amount in zip(owed, amounts, strict=False):
            day: date = challan.issue_date.replace(day=3 + i % 7)
            body_pay = PaymentCreate(
                student_id=student_id,
                amount_minor=amount,
                method="bank" if i % 4 == 0 else "cash",
                reference=f"DEMO-{i + 1:03d}" if i % 4 == 0 else None,
                idempotency_key=uuid4(),
            )
            await collect(conn, body_pay, accountant, datetime.combine(day, time(11), zone))


async def seed_discounts(conn: Any) -> None:
    """One approved sibling discount and one waiting for approval, from this month, so the
    seeded challans stay as they are. Skipped when the school already has a discount."""
    if (await conn.execute(text("SELECT count(*) FROM student_fee_adjustments"))).scalar_one():
        return
    head = (
        await conn.execute(text("SELECT id FROM fee_heads WHERE lower(name) = 'tuition fee'"))
    ).scalar_one_or_none()
    session = (
        await conn.execute(text("SELECT ends_on FROM academic_sessions WHERE is_current"))
    ).first()
    # students with a brother or sister first
    students = list(
        (
            await conn.execute(
                text(
                    "SELECT s.id FROM students s JOIN enrollments e ON e.student_id = s.id"
                    " AND e.status = 'enrolled' WHERE s.status = 'active'"
                    " ORDER BY (SELECT count(*) FROM students o WHERE o.family_id = s.family_id)"
                    " DESC, s.admission_no LIMIT 2"
                )
            )
        ).scalars()
    )
    today = await school_today(conn)
    if head is None or session is None or len(students) < 2 or today > session.ends_on:
        return
    actor = (await conn.execute(text("SELECT current_setting('app.user_id', true)"))).scalar_one()

    async def act_as(user: str) -> None:  # the database stamps who asked and who approved
        await conn.execute(text("SELECT set_config('app.user_id', :u, true)"), {"u": user})

    async def user_id(username: str) -> str:
        query = text("SELECT id FROM users WHERE lower(username) = :u")
        return str((await conn.execute(query, {"u": username})).scalar_one())

    accountant, admin = await user_id("accountant"), await user_id("admin")
    insert = text(
        "INSERT INTO student_fee_adjustments (student_id, fee_head_id, type, value,"
        " first_period, last_period, reason, status, requested_by, requested_at)"
        " VALUES (:s, :h, :t, :v, :first, :last, :reason, 'pending', :by, now()) RETURNING id"
    )
    months = {"first": f"{today:%Y-%m}", "last": f"{session.ends_on:%Y-%m}"}
    await act_as(accountant)
    ids = []
    for student, percent, reason in (
        (students[0], 10, "Sibling discount"),
        (students[1], 50, "Scholarship requested by the family"),
    ):
        row = {"s": student, "h": head, "t": "percent", "v": percent, "reason": reason}
        ids.append((await conn.execute(insert, {**row, **months, "by": accountant})).scalar_one())
    await act_as(admin)
    await conn.execute(
        text(
            "UPDATE student_fee_adjustments SET status = 'approved',"
            " decision_reason = 'Second child in the school' WHERE id = :id"
        ),
        {"id": ids[0]},
    )
    await act_as(actor)


async def link_demo_parent(conn: Any) -> None:
    """The `parent` user is the guardian with the most linked children."""
    await conn.execute(
        text(
            "UPDATE guardians SET user_id = u.id FROM users u"
            " WHERE u.username = 'parent' AND guardians.id = ("
            "   SELECT guardian_id FROM student_guardians GROUP BY guardian_id"
            "   ORDER BY count(*) DESC, guardian_id LIMIT 1)"
            " AND NOT EXISTS (SELECT 1 FROM guardians x WHERE x.user_id = u.id)"
        )
    )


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
            # Migration 0019 creates this one "off": the demo schools get it.
            await conn.execute(
                text(
                    "UPDATE feature_flags SET stage = 'pilot'"
                    " WHERE key = 'parent_portal' AND stage = 'off'"
                )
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
                await conn.execute(  # like onboarding: every school starts with a session
                    text(
                        "INSERT INTO academic_sessions (name, starts_on, ends_on, is_current)"
                        " SELECT '2026-27', DATE '2026-04-01', DATE '2027-03-31', true"
                        " WHERE NOT EXISTS (SELECT 1 FROM academic_sessions)"
                    )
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
                if school["slug"] == "al-noor":
                    await seed_academics(conn, school["branches"][0][0])
                    await seed_attendance(conn)
                    await seed_fees(conn)
                    await seed_discounts(conn)
                    await link_demo_parent(conn)
            print(f"seeded {school['slug']} ({school['slug']}.localhost)")
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
