"""M2 core: classes, sections, subjects, students, guardians, families, enrollment, staff."""

from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.passwords import hash_password
from app.core.rbac import grant_role
from app.core.tokens import create_access_token
from tests.conftest import TEST_USER_ID, School, set_context

pytestmark = pytest.mark.anyio

S = "/api/v1/students"
GUARDIAN = {
    "first_name": "Aslam",
    "last_name": "Khan",
    "relation": "father",
    "phone": "0300-1112223",
}


def _h(school: School, user_id: UUID | None = None) -> dict[str, str]:
    token, _ = create_access_token(user_id or school.user_id, school.id, 0)
    return {"Host": school.host, "Authorization": f"Bearer {token}"}


async def _user(
    owner: AsyncEngine, school: School, role_key: str, branch: UUID | None = None
) -> UUID:
    uid = uuid4()
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text("INSERT INTO users (id, username, password_hash) VALUES (:id, :u, :h)"),
            {"id": uid, "u": f"{role_key}-{uid.hex[:8]}", "h": hash_password("pw-for-test-user-1")},
        )
        await grant_role(conn, uid, role_key, branch)
    return uid


async def _setup(c: httpx.AsyncClient, school: School, branch: int = 0) -> tuple[str, str]:
    """A class with one section in the given branch; returns (class_id, section_id)."""
    h = _h(school)
    cls = await c.post(
        f"{S}/classes",
        headers=h,
        json={"branch_id": str(school.branch_ids[branch]), "name": "Grade 5", "level_order": 5},
    )
    assert cls.status_code == 201, cls.text
    sec = await c.post(
        f"{S}/sections", headers=h, json={"class_id": cls.json()["id"], "name": "A", "capacity": 2}
    )
    assert sec.status_code == 201, sec.text
    return cls.json()["id"], sec.json()["id"]


async def test_class_section_subject_crud(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    h = _h(a)
    class_id, section_id = await _setup(client, a)
    dup = await client.post(
        f"{S}/classes", headers=h, json={"branch_id": str(a.branch_ids[0]), "name": "Grade 5"}
    )
    assert dup.status_code == 409
    sub = await client.post(f"{S}/subjects", headers=h, json={"name": "Maths", "code": "MTH"})
    assert sub.status_code == 201
    assert (
        await client.post(f"{S}/subjects", headers=h, json={"name": "Maths"})
    ).status_code == 409
    put = await client.put(
        f"{S}/classes/{class_id}/subjects", headers=h, json={"subject_ids": [sub.json()["id"]]}
    )
    assert put.json()["subject_ids"] == [sub.json()["id"]]
    assert (await client.delete(f"{S}/subjects/{sub.json()['id']}", headers=h)).status_code == 409
    renamed = await client.patch(f"{S}/classes/{class_id}", headers=h, json={"name": "Grade 6"})
    assert renamed.json()["name"] == "Grade 6"
    assert renamed.json()["sections"][0]["id"] == section_id
    assert (await client.delete(f"{S}/classes/{class_id}", headers=h)).status_code == 409
    assert (await client.delete(f"{S}/sections/{section_id}", headers=h)).status_code == 204
    assert (await client.delete(f"{S}/classes/{class_id}", headers=h)).status_code == 204
    assert (await client.get(f"{S}/classes/{class_id}", headers=h)).status_code == 404


async def test_student_with_family_siblings_and_enrollment(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    h = _h(a)
    class_id, section_id = await _setup(client, a)
    r = await client.post(
        S,
        headers=h,
        json={
            "first_name": "Ali",
            "last_name": "Khan",
            "guardians": [GUARDIAN],
            "section_id": section_id,
        },
    )
    assert r.status_code == 201, r.text
    s1 = r.json()
    assert s1["admission_no"].startswith("STU-")
    assert s1["enrollment"]["roll_no"] == 1 and s1["enrollment"]["class_id"] == class_id
    assert s1["guardians"][0]["is_primary"] is True

    # same name is not an identifier: a second "Ali Khan" is a different student
    r2 = await client.post(
        S,
        headers=h,
        json={
            "first_name": "Ali",
            "last_name": "Khan",
            "family_id": s1["family"]["id"],
            "section_id": section_id,
        },
    )
    assert r2.status_code == 201, r2.text
    s2 = r2.json()
    assert s2["id"] != s1["id"] and s2["family"]["id"] == s1["family"]["id"]
    assert [g["id"] for g in s2["guardians"]] == [s1["guardians"][0]["id"]]
    assert [x["id"] for x in s2["siblings"]] == [s1["id"]]
    assert s2["enrollment"]["roll_no"] == 2

    # capacity is 2: a third student cannot join
    r3 = await client.post(
        S, headers=h, json={"first_name": "Sara", "guardians": [GUARDIAN], "section_id": section_id}
    )
    assert r3.status_code == 409 and "full" in r3.json()["detail"]

    fams = await client.get(f"{S}/families", headers=h, params={"q": "1112223"})
    assert [f["id"] for f in fams.json()] == [s1["family"]["id"]]
    assert len(fams.json()[0]["students"]) == 2

    # list: search, class and section filters, paging
    page = await client.get(S, headers=h, params={"q": "aslam", "page_size": 1})
    assert page.json()["total"] == 2 and len(page.json()["items"]) == 1
    flt = await client.get(S, headers=h, params={"section_id": section_id, "status": "active"})
    assert flt.json()["total"] == 2
    assert (await client.get(S, headers=h, params={"class_id": str(uuid4())})).json()["total"] == 0

    # edit, duplicate admission_no, status
    upd = await client.patch(
        f"{S}/{s1['id']}", headers=h, json={"admission_no": "ADM-77", "medical_notes": "asthma"}
    )
    assert upd.json()["admission_no"] == "ADM-77"
    clash = await client.patch(f"{S}/{s2['id']}", headers=h, json={"admission_no": "ADM-77"})
    assert clash.status_code == 409
    st = await client.put(f"{S}/{s2['id']}/status", headers=h, json={"status": "inactive"})
    assert st.json()["status"] == "inactive"
    assert (
        await client.put(f"{S}/{s2['id']}/enrollment", headers=h, json={"section_id": section_id})
    ).status_code == 409

    # guardian edit + add
    gid = s1["guardians"][0]["id"]
    g = await client.patch(f"{S}/guardians/{gid}", headers=h, json={"phone": "0321-0000000"})
    assert g.json()["phone"] == "0321-0000000"
    added = await client.post(
        f"{S}/{s1['id']}/guardians",
        headers=h,
        json={**GUARDIAN, "first_name": "Zainab", "relation": "mother"},
    )
    assert added.status_code == 201 and len(added.json()["guardians"]) == 2

    # one enrollment row per student per session: re-enrolling updates, never duplicates
    other = (
        await client.post(f"{S}/sections", headers=h, json={"class_id": class_id, "name": "B"})
    ).json()["id"]
    moved = await client.put(f"{S}/{s1['id']}/enrollment", headers=h, json={"section_id": other})
    assert moved.json()["enrollment"]["section_name"] == "B"
    assert (await client.get(f"{S}/{s1['id']}", headers=h)).json()["enrollment"]["roll_no"] == 1


async def test_staff_and_class_teacher(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    h = _h(a)
    _, section_id = await _setup(client, a)
    teacher_user = await _user(owner_engine, a, "teacher")
    r = await client.post(
        f"{S}/staff",
        headers=h,
        json={
            "branch_id": str(a.branch_ids[0]),
            "name": "Nadia Iqbal",
            "user_id": str(teacher_user),
        },
    )
    assert r.status_code == 201, r.text
    t = r.json()
    assert t["employee_no"].startswith("EMP-")
    again = await client.post(
        f"{S}/staff",
        headers=h,
        json={"branch_id": str(a.branch_ids[0]), "name": "Other", "user_id": str(teacher_user)},
    )
    assert again.status_code == 409
    ghost = await client.post(
        f"{S}/staff",
        headers=h,
        json={"branch_id": str(a.branch_ids[0]), "name": "Ghost", "user_id": str(uuid4())},
    )
    assert ghost.status_code == 422
    ct = await client.put(
        f"{S}/sections/{section_id}/class-teacher", headers=h, json={"staff_id": t["id"]}
    )
    assert ct.json()["class_teacher_name"] == "Nadia Iqbal"
    other_branch_staff = (
        await client.post(
            f"{S}/staff", headers=h, json={"branch_id": str(a.branch_ids[1]), "name": "Far Away"}
        )
    ).json()
    bad = await client.put(
        f"{S}/sections/{section_id}/class-teacher",
        headers=h,
        json={"staff_id": other_branch_staff["id"]},
    )
    assert bad.status_code == 422
    upd = await client.patch(f"{S}/staff/{t['id']}", headers=h, json={"designation": "Teacher"})
    assert upd.json()["designation"] == "Teacher"
    lst = await client.get(f"{S}/staff", headers=h, params={"q": "nadia"})
    assert lst.json()["total"] == 1


async def test_branch_scope_gives_404(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    admin = _h(a)
    _, far_section = await _setup(client, a, branch=1)  # branch 1
    far = (
        await client.post(
            S,
            headers=admin,
            json={"first_name": "Far", "guardians": [GUARDIAN], "section_id": far_section},
        )
    ).json()
    # a principal only for branch 0
    uid = await _user(owner_engine, a, "principal", a.branch_ids[0])
    h = _h(a, uid)
    assert (await client.get(f"{S}/{far['id']}", headers=h)).status_code == 404
    assert (
        await client.patch(f"{S}/{far['id']}", headers=h, json={"first_name": "x"})
    ).status_code == 404
    assert (await client.get(S, headers=h)).json()["total"] == 0
    assert (await client.get(f"{S}/classes", headers=h)).json() == []
    assert (await client.get(f"{S}/families", headers=h)).json() == []
    assert (
        await client.post(
            S,
            headers=h,
            json={"first_name": "N", "guardians": [GUARDIAN], "section_id": far_section},
        )
    ).status_code == 404
    assert (
        await client.post(
            f"{S}/classes", headers=h, json={"branch_id": str(a.branch_ids[1]), "name": "X"}
        )
    ).status_code == 404
    # ... but works in their own branch
    own = await client.post(
        S,
        headers=h,
        json={"first_name": "Near", "guardians": [GUARDIAN], "branch_id": str(a.branch_ids[0])},
    )
    assert own.status_code == 201
    # subjects are school-wide: a branch-scoped principal cannot change them
    assert (await client.post(f"{S}/subjects", headers=h, json={"name": "Art"})).status_code == 403


async def test_permissions_and_module_off(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    class_id, section_id = await _setup(client, a)
    student = (
        await client.post(
            S,
            headers=_h(a),
            json={"first_name": "Ali", "guardians": [GUARDIAN], "section_id": section_id},
        )
    ).json()
    teacher = _h(a, await _user(owner_engine, a, "teacher"))
    assert (await client.get(S, headers=teacher)).status_code == 200  # students.view
    assert (await client.get(f"{S}/classes", headers=teacher)).status_code == 200  # academics.view
    assert (
        await client.post(S, headers=teacher, json={"first_name": "x", "guardians": [GUARDIAN]})
    ).status_code == 403
    assert (await client.get(f"{S}/staff", headers=teacher)).status_code == 403
    assert (
        await client.post(
            f"{S}/classes", headers=teacher, json={"branch_id": str(a.branch_ids[0]), "name": "Z"}
        )
    ).status_code == 403
    accountant = _h(a, await _user(owner_engine, a, "accountant"))
    assert (await client.get(S, headers=accountant)).status_code == 200
    assert (
        await client.patch(f"{S}/{student['id']}", headers=accountant, json={"first_name": "x"})
    ).status_code == 403
    parent = _h(a, await _user(owner_engine, a, "parent"))
    assert (await client.get(S, headers=parent)).status_code == 403

    # another school's ids are invisible
    assert (await client.get(f"{S}/{student['id']}", headers=_h(b))).status_code == 404
    assert (await client.get(f"{S}/classes/{class_id}", headers=_h(b))).status_code == 404
    assert (await client.get(S, headers=_h(b))).json()["total"] == 0
    cross = await client.post(
        S,
        headers=_h(b),
        json={"first_name": "Q", "guardians": [GUARDIAN], "section_id": section_id},
    )
    assert cross.status_code == 404
    cross_family = await client.post(
        S, headers=_h(b), json={"first_name": "Q", "family_id": student["family"]["id"]}
    )
    assert cross_family.status_code == 404

    # module off: every endpoint answers 403, data is kept
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text("UPDATE tenant_modules SET enabled = false WHERE module_key = 'students'")
        )
    for path in (S, f"{S}/classes", f"{S}/staff", f"{S}/subjects", f"{S}/families"):
        assert (await client.get(path, headers=_h(a))).status_code == 403, path
    me = await client.get("/api/v1/auth/me", headers=_h(a))
    assert not any(
        p.startswith(("students.", "academics.", "staff.")) for p in me.json()["permissions"]
    )


async def test_view_only_roles_get_masked_pii(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    _, section_id = await _setup(client, a)
    guardian = {
        **GUARDIAN,
        "cnic": "35202-1234567-1",
        "email": "aslam@example.com",
        "is_primary": True,
    }
    created = await client.post(
        S,
        headers=_h(a),
        json={
            "first_name": "Ali",
            "medical_notes": "asthma",
            "guardians": [guardian],
            "section_id": section_id,
        },
    )
    assert created.status_code == 201, created.text
    sid = created.json()["id"]
    full = created.json()["guardians"][0]
    assert full["cnic"] == "35202-1234567-1"
    assert created.json()["medical_notes"] == "asthma"

    teacher = _h(a, await _user(owner_engine, a, "teacher"))
    detail = (await client.get(f"{S}/{sid}", headers=teacher)).json()
    g = detail["guardians"][0]
    assert g["cnic"] == "*****-*******-1"
    assert g["phone"] == "****-****223"
    assert g["email"] == "a***@example.com"
    assert g["first_name"] == "Aslam"
    assert detail["medical_notes"] is None
    assert set(g) == set(full)  # same response shape
    fam = (await client.get(f"{S}/families", headers=teacher)).json()
    assert fam[0]["guardians"][0]["cnic"] == "*****-*******-1"
    one = await client.get(f"{S}/guardians/{full['id']}", headers=teacher)
    assert one.json()["cnic"] == "*****-*******-1"
    # a manager of another branch only is masked too
    far = _h(a, await _user(owner_engine, a, "principal", a.branch_ids[1]))
    assert (await client.get(f"{S}/{sid}", headers=far)).status_code == 404
    # a manager in the student's branch sees everything
    near = _h(a, await _user(owner_engine, a, "principal", a.branch_ids[0]))
    seen = (await client.get(f"{S}/{sid}", headers=near)).json()
    assert seen["guardians"][0]["cnic"] == "35202-1234567-1"
    assert seen["medical_notes"] == "asthma"


async def test_staff_user_link_needs_role_in_branch(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    # custom role: staff.manage only (no users.manage), branch 0
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("INSERT INTO roles (key, name) VALUES ('hr_clerk', 'HR clerk')"))
        for key in ("staff.view", "staff.manage"):
            await conn.execute(
                text(
                    "INSERT INTO role_permissions (role_id, permission_key)"
                    " SELECT id, :k FROM roles WHERE key = 'hr_clerk'"
                ),
                {"k": key},
            )
    principal = _h(a, await _user(owner_engine, a, "hr_clerk", a.branch_ids[0]))
    in_branch = await _user(owner_engine, a, "teacher", a.branch_ids[0])
    other_branch = await _user(owner_engine, a, "teacher", a.branch_ids[1])
    ok = await client.post(
        f"{S}/staff",
        headers=principal,
        json={"branch_id": str(a.branch_ids[0]), "name": "In", "user_id": str(in_branch)},
    )
    assert ok.status_code == 201, ok.text
    bad = await client.post(
        f"{S}/staff",
        headers=principal,
        json={"branch_id": str(a.branch_ids[0]), "name": "Out", "user_id": str(other_branch)},
    )
    assert bad.status_code == 422, bad.text
    # the all-branches admin (users.manage) may link anyone
    ok2 = await client.post(
        f"{S}/staff",
        headers=_h(a),
        json={"branch_id": str(a.branch_ids[0]), "name": "Admin", "user_id": str(other_branch)},
    )
    assert ok2.status_code == 201, ok2.text


async def test_view_only_list_masks_phone_and_phone_search_needs_manage(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    _, section_id = await _setup(client, a)
    created = await client.post(
        S,
        headers=_h(a),
        json={
            "first_name": "Ali",
            "guardians": [{**GUARDIAN, "is_primary": True}],
            "section_id": section_id,
        },
    )
    assert created.status_code == 201, created.text
    teacher = _h(a, await _user(owner_engine, a, "teacher"))
    rows = (await client.get(S, headers=teacher)).json()["items"]
    assert rows[0]["guardian_phone"] == "****-****223"
    full = (await client.get(S, headers=_h(a))).json()["items"]
    assert full[0]["guardian_phone"] == "0300-1112223"
    # phone search: no match for view-only callers, a match for the manager
    assert (await client.get(S, headers=teacher, params={"q": "1112223"})).json()["total"] == 0
    assert (await client.get(S, headers=_h(a), params={"q": "1112223"})).json()["total"] == 1
    hidden = await client.get(f"{S}/families", headers=teacher, params={"q": "1112223"})
    assert hidden.json() == []
    found = await client.get(f"{S}/families", headers=_h(a), params={"q": "1112223"})
    assert len(found.json()) == 1


async def test_staff_link_rejects_all_branches_login_for_non_user_managers(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("INSERT INTO roles (key, name) VALUES ('hr_clerk', 'HR clerk')"))
        await conn.execute(
            text(
                "INSERT INTO role_permissions (role_id, permission_key)"
                " SELECT id, 'staff.manage' FROM roles WHERE key = 'hr_clerk'"
            )
        )
        await conn.execute(
            text(
                "INSERT INTO role_permissions (role_id, permission_key)"
                " SELECT id, 'staff.view' FROM roles WHERE key = 'hr_clerk'"
            )
        )
    clerk = _h(a, await _user(owner_engine, a, "hr_clerk", a.branch_ids[0]))
    all_branches = await _user(owner_engine, a, "teacher")  # branch_id NULL
    r = await client.post(
        f"{S}/staff",
        headers=clerk,
        json={"branch_id": str(a.branch_ids[0]), "name": "X", "user_id": str(all_branches)},
    )
    assert r.status_code == 422, r.text
    ok = await client.post(
        f"{S}/staff",
        headers=_h(a),
        json={"branch_id": str(a.branch_ids[0]), "name": "X", "user_id": str(all_branches)},
    )
    assert ok.status_code == 201, ok.text


async def test_family_without_students_is_closed_to_view_only_users(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        family = (
            await conn.execute(
                text(
                    "INSERT INTO families (family_no, primary_phone)"
                    " VALUES ('FAM-ORPHAN', '0300-7778889') RETURNING id"
                )
            )
        ).scalar_one()
        guardian = (
            await conn.execute(
                text(
                    "INSERT INTO guardians (family_id, first_name, relation, phone, cnic)"
                    " VALUES (:f, 'Orphan', 'father', '0300-7778889', '35202-1234567-1')"
                    " RETURNING id"
                ),
                {"f": family},
            )
        ).scalar_one()
    teacher = _h(a, await _user(owner_engine, a, "teacher"))
    by_phone = await client.get(f"{S}/families", headers=teacher, params={"q": "7778889"})
    assert by_phone.status_code == 200 and by_phone.json() == []
    seen = (await client.get(f"{S}/guardians/{guardian}", headers=teacher)).json()
    assert seen["phone"] == "****-****889" and seen["cnic"] == "*****-*******-1"
    # someone who may manage students still finds it
    found = await client.get(f"{S}/families", headers=_h(a), params={"q": "7778889"})
    assert [f["id"] for f in found.json()] == [str(family)]


async def test_staff_branch_move_rechecks_linked_login(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("INSERT INTO roles (key, name) VALUES ('hr_clerk', 'HR clerk')"))
        await conn.execute(
            text(
                "INSERT INTO role_permissions (role_id, permission_key)"
                " SELECT id, p FROM roles, unnest(ARRAY['staff.view', 'staff.manage']) AS p"
                " WHERE key = 'hr_clerk'"
            )
        )
    clerk = _h(a, await _user(owner_engine, a, "hr_clerk"))  # all branches, no users.manage
    login = await _user(owner_engine, a, "teacher", a.branch_ids[0])
    made = await client.post(
        f"{S}/staff",
        headers=clerk,
        json={"branch_id": str(a.branch_ids[0]), "name": "Mover", "user_id": str(login)},
    )
    assert made.status_code == 201, made.text
    url = f"{S}/staff/{made.json()['id']}"
    move = {"branch_id": str(a.branch_ids[1])}
    refused = await client.patch(url, headers=clerk, json=move)
    assert refused.status_code == 422, refused.text
    renamed = await client.patch(url, headers=clerk, json={"name": "Stays"})
    assert renamed.status_code == 200
    unlinked = await client.patch(url, headers=clerk, json={**move, "user_id": None})
    assert unlinked.status_code == 200, unlinked.text
