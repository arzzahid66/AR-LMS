"""Student CSV import (M2): upload and check, decide the doubtful rows, import.

Nothing reaches the student tables before POST .../run, which re-checks inside its own
transaction and writes every accepted row or none. The uploaded rows are kept in
student_imports only while the import is open (docs/handoffs/m2-import.md). Row values are
never logged. Permission students.manage, scoped to the import's branch.
"""

import hashlib
import json
import logging
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
from functools import partial
from typing import Annotated, Any, Literal
from uuid import UUID

import anyio
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import StatementError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.body import body_first
from app.core.csvfile import NO_STORE, CsvResponse, csv_response
from app.core.gate import Gate
from app.core.rbac import Access, guard, not_found
from app.core.tenancy import CurrentTenantDB, set_job_context
from app.modules.students.common import (
    DENIED_RESP,
    PlanUsage,
    conflicts,
    free_numbers,
    plan_usage,
    require_branch,
    scope_ids,
)
from app.modules.students.import_check import (
    COLUMNS,
    EXAMPLE,
    MAX_BYTES,
    PROBLEMS,
    Family,
    FamilyPlan,
    FileError,
    Group,
    Guardian,
    GuardianBook,
    Issue,
    Match,
    Person,
    Raw,
    Result,
    Row,
    Section,
    Snapshot,
    check,
    parse_file,
)
from app.modules.students.people import (
    INSERT_ENROLLMENT,
    INSERT_FAMILY,
    INSERT_GUARDIAN,
    INSERT_LINK,
    INSERT_STUDENT,
    MANAGE,
    STUDENT_CONFLICTS,
    VIEW,
    StudentFields,
)

logger = logging.getLogger("app.students.imports")

KEEP = timedelta(days=7)  # an upload nobody imports is cleared after this
# checked uploads per user (every one is kept, cleared, in student_imports): each tells the
# uploader whether a student they cannot see matches, so guessing in bulk must be slow
UPLOADS_PER_HOUR = 20
UPLOADS_PER_DAY = 60
JSON_BYTES = 256 * 1024  # 2,000 decisions are about 110 KB
ENDED = "this session has ended: choose the current or a coming session"
CHANGED = "the data changed since the check: nothing was imported, check the rows again"

_EXPIRE = (
    "UPDATE student_imports SET status = 'expired', rows = NULL, decisions = NULL"
    " WHERE status = 'checked' AND created_at < now() - interval '7 days'"
)


async def _no_store(response: Response) -> None:
    response.headers.update(NO_STORE)


def _body_limit(endpoint: str) -> int:
    return MAX_BYTES if endpoint == "upload_import" else JSON_BYTES


# every route that checks or locks an import: one at a time per user, 2 per process (the checks
# share Python's lock, so more would only slow everybody else)
GATE = Gate()
HEAVY = frozenset(
    {
        "upload_import",
        "get_import",
        "decide_import",
        "download_import_errors",
        "discard_import",
        "run_import",
    }
)


async def _off_loop[**P, T](func: Callable[P, T], *args: P.args, **kwargs: P.kwargs) -> T:
    """A worker thread that is free at once: GATE already bounds the imports that run, so none
    waits for a thread while it holds its database connection."""
    return await anyio.to_thread.run_sync(partial(func, *args, **kwargs))


router = APIRouter(
    # the body is read before any database connection is taken (app/core/body.py)
    route_class=body_first(
        _body_limit, "the upload is too large: a file can be 2 MB at most", GATE, HEAVY
    ),
    prefix="/imports",
    tags=["students: import"],
    responses=DENIED_RESP,
    dependencies=[Depends(_no_store)],
)

Status = Literal["checked", "imported", "discarded", "expired"]


class ImportRow(BaseModel):
    row_no: int  # as in the spreadsheet (the header is row 1)
    status: Literal["ready", "error", "duplicate"]
    values: dict[str, str]
    issues: list[Issue]
    matches: list[Match]
    decision: Literal["skip", "new"] | None
    family: FamilyPlan


class Totals(BaseModel):
    rows: int = 0
    ready: int = 0  # no error, nothing to decide
    errors: int = 0
    duplicates: int = 0  # possible duplicates, decided or not
    undecided: int = 0
    skipped: int = 0  # duplicates decided "skip"
    to_import: int = 0


class Summary(BaseModel):
    """Counts only: what stays after the rows are cleared."""

    imported: int
    skipped: int
    errors: int
    families_created: int
    guardians_created: int


class ImportInfo(BaseModel):
    id: UUID
    status: Status
    branch_id: UUID
    session_id: UUID
    row_count: int
    created_at: datetime
    expires_at: datetime | None  # while open
    imported_at: datetime | None
    summary: Summary | None  # once imported


class ImportPlanUsage(PlanUsage):
    after_import: int  # active students if the rows now set to import go in
    will_exceed: bool  # after_import is above the cap (the import still runs)


class ImportReport(ImportInfo):
    token: str | None  # send back to run: proves the person saw this very result
    totals: Totals | None
    rows: list[ImportRow]
    # for common names in the file, possible matches in branches the user cannot see are not
    # listed (says nothing about whether there were any): the head office can check them
    other_branch_matches_limited: bool = False
    plan: ImportPlanUsage | None = None  # while the file is open for import


class RowDecision(BaseModel):
    """Only the fields sent are changed; null takes a decision back."""

    row_no: int = Field(ge=2, le=10_000_000)
    duplicate: Literal["skip", "new"] | None = None
    join_family: bool | None = None


class Decisions(BaseModel):
    decisions: list[RowDecision] = Field(min_length=1, max_length=2000)


class RunBody(BaseModel):
    token: str = Field(max_length=64)


@dataclass
class Stored:
    id: UUID
    status: Status
    branch_id: UUID
    session_id: UUID
    row_count: int
    created_at: datetime
    imported_at: datetime | None
    summary: dict[str, int] | None
    rows: list[dict[str, Any]] | None
    decisions: dict[str, dict[str, Any]] | None
    file_sha256: str
    overdue: bool

    @property
    def effective(self) -> Status:
        return "expired" if self.status == "checked" and self.overdue else self.status

    def raws(self) -> list[Raw]:
        return [Raw(r["n"], r["v"], r["x"]) for r in self.rows or []]

    def info(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "status": self.effective,
            "branch_id": self.branch_id,
            "session_id": self.session_id,
            "row_count": self.row_count,
            "created_at": self.created_at,
            "expires_at": self.created_at + KEEP if self.effective == "checked" else None,
            "imported_at": self.imported_at,
            "summary": self.summary,
        }


_STORED = (
    "SELECT id, status, branch_id, session_id, row_count, created_at, imported_at, summary,"
    " rows, decisions, file_sha256, created_at < now() - interval '7 days' AS overdue"
    " FROM student_imports"
)


async def _stored(
    db: CurrentTenantDB, access: Access, import_id: UUID, lock: bool = False
) -> Stored:
    sql = _STORED + " WHERE id = :id" + (" FOR UPDATE" if lock else "")
    row = (await db.session.execute(text(sql), {"id": import_id})).first()
    if row is None:
        raise not_found("import")
    require_branch(access, MANAGE, row.branch_id, "import")
    return Stored(**row._asdict())


def _open(imp: Stored) -> Stored:
    if imp.effective != "checked":
        raise HTTPException(status_code=409, detail=f"this import is already {imp.effective}")
    return imp


async def _snapshot(
    db: CurrentTenantDB, access: Access, branch_id: UUID, session_id: UUID
) -> Snapshot:
    """This school's students, families and the branch's classes (RLS: no other school's)."""

    async def all_of(sql: str, **params: Any) -> list[Any]:
        return list((await db.session.execute(text(sql), params)).all())

    students = await all_of(
        "SELECT id, family_id, branch_id, admission_no, first_name, last_name, dob FROM students"
        " ORDER BY id"
    )
    guardians = await all_of(
        "SELECT id, family_id, first_name, last_name, relation, phone, cnic FROM guardians"
        " ORDER BY id"
    )
    links = await all_of("SELECT student_id, guardian_id FROM student_guardians ORDER BY id")
    families = await all_of("SELECT id, family_no, primary_phone FROM families ORDER BY id")
    sections = await all_of(
        "SELECT c.name AS class_name, s.id, s.name, s.capacity FROM classes c"
        " LEFT JOIN sections s ON s.class_id = c.id WHERE c.branch_id = :b ORDER BY c.id, s.id",
        b=branch_id,
    )
    places = await all_of(
        "SELECT section_id, roll_no, status FROM enrollments WHERE session_id = :s", s=session_id
    )
    enrolled: dict[UUID, int] = {}
    rolls: dict[UUID, set[int]] = {}
    for p in places:
        if p.status == "enrolled":
            enrolled[p.section_id] = enrolled.get(p.section_id, 0) + 1
        if p.roll_no is not None:
            rolls.setdefault(p.section_id, set()).add(p.roll_no)
    branches = await all_of("SELECT id FROM branches")
    view = scope_ids(access, VIEW)
    manage = scope_ids(access, MANAGE)
    return Snapshot(
        students=[Person(**r._asdict()) for r in students],
        guardians=[Guardian(**r._asdict()) for r in guardians],
        links=[(r.student_id, r.guardian_id) for r in links],
        families=[Family(**r._asdict()) for r in families],
        sections=[
            (
                r.class_name,
                Section(r.id, r.class_name, r.name, r.capacity) if r.id else None,
            )
            for r in sections
        ],
        enrolled=enrolled,
        rolls=rolls,
        view=None if view is None else set(view),
        manage=None if manage is None else set(manage),
        hidden_branches=view is not None and any(b.id not in view for b in branches),
    )


def _token(result: Result) -> str:
    """Changes whenever anything the person was shown about a row changes."""
    state = [
        [
            r.raw.n,
            sorted((i.column, i.code) for i in r.issues),
            r.seen,
            r.decision,
            str(r.section_id),
            r.plan.kind,
            r.plan.family_no,
            r.plan.with_rows,
            r.suggest_key,
            r.plan.join,
        ]
        for r in result.rows
    ]
    return hashlib.sha256(json.dumps(state).encode()).hexdigest()


def _totals(rows: list[Row]) -> Totals:
    t = Totals(rows=len(rows))
    for row in rows:
        status = row.status
        t.ready += status == "ready"
        t.errors += status == "error"
        t.duplicates += status == "duplicate"
        t.undecided += status == "duplicate" and row.decision is None
        t.skipped += status == "duplicate" and row.decision == "skip"
        t.to_import += status == "ready" or (status == "duplicate" and row.decision == "new")
    return t


def _plan_after(usage: PlanUsage, to_import: int) -> ImportPlanUsage:
    after = usage.active_students + to_import
    return ImportPlanUsage(
        **usage.model_dump(),
        after_import=after,
        will_exceed=usage.cap is not None and after > usage.cap,
    )


def _report(imp: Stored, result: Result | None, usage: PlanUsage | None = None) -> ImportReport:
    if result is None:
        return ImportReport(**imp.info(), token=None, totals=None, rows=[])
    rows = [
        ImportRow(
            row_no=r.raw.n,
            status=r.status,
            values=dict(zip(COLUMNS, r.raw.v, strict=True)),
            issues=r.issues,
            matches=r.matches,
            decision=r.decision,
            family=r.plan,
        )
        for r in result.rows
    ]
    totals = _totals(result.rows)
    return ImportReport(
        **imp.info(),
        plan=None if usage is None else _plan_after(usage, totals.to_import),
        token=_token(result),
        totals=totals,
        rows=rows,
        other_branch_matches_limited=result.limited,
    )


async def _checked(db: CurrentTenantDB, access: Access, imp: Stored) -> Result:
    school = await _snapshot(db, access, imp.branch_id, imp.session_id)
    return await _off_loop(check, imp.raws(), school, imp.decisions or {})


async def _current_report(db: CurrentTenantDB, access: Access, imp: Stored) -> ImportReport:
    if imp.effective != "checked":
        return _report(imp, None)
    result = await _checked(db, access, imp)
    return await _off_loop(_report, imp, result, await plan_usage(db))


async def _session_is_open(db: CurrentTenantDB, session_id: UUID) -> bool | None:
    """The current session or one that has not ended (school's day); None = no such session."""
    row = (
        await db.session.execute(
            text(
                "SELECT is_current OR ends_on >= (now() AT TIME ZONE 'Asia/Karachi')::date AS open"
                " FROM academic_sessions WHERE id = :id"
            ),
            {"id": session_id},
        )
    ).first()
    return None if row is None else bool(row.open)


async def _limit_uploads(db: CurrentTenantDB) -> None:
    """One user's uploads wait for each other (lock until commit), so none slips past."""
    await db.session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"),
        {"k": f"student-import:{db.tenant_id}:{db.user_id}"},
    )
    used = (
        await db.session.execute(
            text(
                "SELECT count(*) FILTER (WHERE created_at > now() - interval '1 hour') AS hour,"
                " count(*) AS day FROM student_imports"
                " WHERE created_by = :u AND created_at > now() - interval '24 hours'"
            ),
            {"u": db.user_id},
        )
    ).one()
    for count, limit, per in (
        (used.hour, UPLOADS_PER_HOUR, "an hour"),
        (used.day, UPLOADS_PER_DAY, "a day"),
    ):
        if count >= limit:
            raise HTTPException(
                status_code=429,
                detail=f"too many uploads: at most {limit} in {per}, try again later",
            )


@contextmanager
def _quiet() -> Iterator[None]:
    """A database error's own text can quote a value from the file: log its code only."""
    try:
        yield
    except StatementError as exc:
        code = getattr(exc.orig, "sqlstate", None) or type(exc.orig).__name__
        logger.error("student import: database error %s", code)
        raise HTTPException(status_code=500, detail="the import failed") from None


@router.get("/template.csv", operation_id="downloadImportTemplate", response_class=CsvResponse)
async def download_import_template(_: Annotated[Access, guard(MANAGE)]) -> CsvResponse:
    return csv_response("students-template.csv", COLUMNS, [EXAMPLE])


@router.post(
    "",
    status_code=201,
    operation_id="uploadStudentImport",
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"text/csv": {"schema": {"type": "string", "format": "binary"}}},
        }
    },
)
async def upload_import(
    request: Request,
    branch_id: UUID,
    session_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> ImportReport:
    """The body is the CSV file itself (not a form). Replaces the caller's open upload for the
    same branch and session."""
    s = db.session
    require_branch(access, MANAGE, branch_id, "branch")
    active = await s.execute(
        text("SELECT 1 FROM branches WHERE id = :id AND is_active"), {"id": branch_id}
    )
    if active.first() is None:
        raise not_found("branch")
    open_session = await _session_is_open(db, session_id)
    if open_session is None:
        raise not_found("academic session")
    if not open_session:
        raise HTTPException(status_code=422, detail=ENDED)
    await _limit_uploads(db)
    content = await request.body()  # already read, within MAX_BYTES, by the route class
    try:
        raws = await _off_loop(parse_file, content)
    except FileError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    digest = hashlib.sha256(content).hexdigest()
    await _refuse_imported_file(db, digest)
    await s.execute(text(_EXPIRE))  # also here, for a server whose worker is not running
    await s.execute(
        text(
            "UPDATE student_imports SET status = 'discarded', rows = NULL, decisions = NULL"
            " WHERE status = 'checked' AND created_by = :u AND branch_id = :b AND session_id = :s"
        ),
        {"u": db.user_id, "b": branch_id, "s": session_id},
    )
    with _quiet():
        import_id = (
            await s.execute(
                text(
                    "INSERT INTO student_imports (branch_id, session_id, file_sha256, row_count,"
                    " rows) VALUES (:b, :s, :h, :n, CAST(:rows AS jsonb)) RETURNING id"
                ),
                {
                    "b": branch_id,
                    "s": session_id,
                    "h": digest,
                    "n": len(raws),
                    "rows": json.dumps([{"n": r.n, "v": r.v, "x": r.extra} for r in raws]),
                },
            )
        ).scalar_one()
    return await _current_report(db, access, await _stored(db, access, import_id))


async def _refuse_imported_file(db: CurrentTenantDB, digest: str) -> None:
    done = await db.session.execute(
        text("SELECT 1 FROM student_imports WHERE file_sha256 = :h AND status = 'imported'"),
        {"h": digest},
    )
    if done.first() is not None:
        raise HTTPException(status_code=409, detail="this file has already been imported")


@router.get("", operation_id="listStudentImports")
async def list_imports(
    db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> list[ImportInfo]:
    """The 20 latest in the caller's branches, to resume one or see what was imported."""
    rows = await db.session.execute(
        text(
            _STORED.replace(" rows, decisions,", " NULL AS rows, NULL AS decisions,")
            + " WHERE CAST(:scope AS uuid[]) IS NULL OR branch_id = ANY(:scope)"
            " ORDER BY created_at DESC, id DESC LIMIT 20"
        ),
        {"scope": scope_ids(access, MANAGE)},
    )
    return [ImportInfo(**Stored(**r._asdict()).info()) for r in rows]


@router.get("/{import_id}", operation_id="getStudentImport")
async def get_import(
    import_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> ImportReport:
    """The check is made again against today's data every time."""
    return await _current_report(db, access, await _stored(db, access, import_id))


@router.put("/{import_id}/decisions", operation_id="decideStudentImport")
async def decide_import(
    import_id: UUID,
    body: Decisions,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> ImportReport:
    imp = _open(await _stored(db, access, import_id, lock=True))
    result = await _checked(db, access, imp)
    rows = {r.raw.n: r for r in result.rows}
    saved = dict(imp.decisions or {})
    for d in body.decisions:
        row = rows.get(d.row_no)
        if row is None:
            raise HTTPException(status_code=422, detail=f"row {d.row_no} is not in this file")
        made = dict(saved.get(str(d.row_no), {}))
        if "duplicate" in d.model_fields_set:
            if d.duplicate and not row.matches:
                raise HTTPException(
                    status_code=422, detail=f"row {d.row_no} is not a possible duplicate"
                )
            made["duplicate"] = d.duplicate
            made["seen"] = row.seen
        if "join_family" in d.model_fields_set:
            if d.join_family and row.suggest_key is None:
                raise HTTPException(
                    status_code=422, detail=f"row {d.row_no} has no family suggestion"
                )
            made["join"] = row.suggest_key if d.join_family else None
        saved[str(d.row_no)] = made
    with _quiet():
        await db.session.execute(
            text("UPDATE student_imports SET decisions = CAST(:d AS jsonb) WHERE id = :id"),
            {"d": json.dumps(saved), "id": imp.id},
        )
    imp.decisions = saved
    return await _current_report(db, access, imp)


@router.get(
    "/{import_id}/errors.csv", operation_id="downloadImportErrors", response_class=CsvResponse
)
async def download_import_errors(
    import_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> CsvResponse:
    """The rows with errors, ready to fix and upload again (the last column is ignored)."""
    imp = _open(await _stored(db, access, import_id))
    result = await _checked(db, access, imp)
    lines: list[list[str | None]] = [
        [*r.raw.v, "; ".join(f"{i.column}: {i.message}" for i in r.issues)]
        for r in result.rows
        if r.issues
    ]
    return await _off_loop(csv_response, "students-errors.csv", [*COLUMNS, PROBLEMS], lines)


@router.delete("/{import_id}", status_code=204, operation_id="discardStudentImport")
async def discard_import(
    import_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> None:
    imp = await _stored(db, access, import_id, lock=True)
    if imp.status == "imported":
        raise HTTPException(status_code=409, detail="this import is already imported")
    if imp.status == "checked":
        await db.session.execute(
            text(
                "UPDATE student_imports SET status = 'discarded', rows = NULL, decisions = NULL"
                " WHERE id = :id"
            ),
            {"id": imp.id},
        )


@router.post("/{import_id}/run", operation_id="runStudentImport")
async def run_import(
    import_id: UUID,
    body: RunBody,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> ImportReport:
    """Import every accepted row in this one transaction. Calling it again after it succeeded
    (double press, lost connection) returns the same summary and writes nothing."""
    s = db.session
    imp = await _stored(db, access, import_id, lock=True)  # a second press waits here
    if imp.status == "imported":
        return _report(imp, None)
    _open(imp)
    # Same lock order as the create form (family and admission counters, then sections), so
    # admissions made meanwhile wait and the check below stays true until commit.
    for key in ("family", "admission"):
        await s.execute(
            text(
                "INSERT INTO number_sequences (key, last_value) VALUES (:k, 0)"
                " ON CONFLICT (tenant_id, key)"
                " DO UPDATE SET last_value = number_sequences.last_value"
            ),
            {"k": key},
        )
    await s.execute(
        text(
            "SELECT sec.id FROM sections sec JOIN classes c ON c.id = sec.class_id"
            " WHERE c.branch_id = :b ORDER BY sec.id FOR UPDATE OF sec"
        ),
        {"b": imp.branch_id},
    )
    active = await s.execute(
        text("SELECT 1 FROM branches WHERE id = :id AND is_active"), {"id": imp.branch_id}
    )
    if active.first() is None:
        raise HTTPException(status_code=409, detail=CHANGED)
    if not await _session_is_open(db, imp.session_id):
        raise HTTPException(status_code=409, detail=ENDED)
    await _refuse_imported_file(db, imp.file_sha256)
    school = await _snapshot(db, access, imp.branch_id, imp.session_id)
    result = await _off_loop(check, imp.raws(), school, imp.decisions or {})
    if await _off_loop(_token, result) != body.token:
        raise HTTPException(status_code=409, detail=CHANGED)
    totals = _totals(result.rows)
    if totals.undecided:
        raise HTTPException(status_code=409, detail="decide every possible duplicate first")
    if not totals.to_import:
        raise HTTPException(status_code=409, detail="there is no row to import")
    with _quiet(), conflicts(dict.fromkeys(STUDENT_CONFLICTS, CHANGED), CHANGED):
        summary = await _write(db, imp, school, result.groups, totals)
        await s.execute(
            text(
                "UPDATE student_imports SET status = 'imported', rows = NULL, decisions = NULL,"
                " imported_at = now(), summary = CAST(:sum AS jsonb) WHERE id = :id"
            ),
            {"sum": summary.model_dump_json(), "id": imp.id},
        )
    return _report(await _stored(db, access, imp.id), None)


async def _write(
    db: CurrentTenantDB, imp: Stored, school: Snapshot, groups: list[Group], totals: Totals
) -> Summary:
    """Bulk version of people.create_student, with the same INSERTs."""
    s = db.session
    rows = sorted((r for g in groups for r in g.rows), key=lambda r: r.raw.n)
    bodies = {r.raw.n: r.body for r in rows if r.body}

    async def new_ids(count: int) -> list[UUID]:
        got = await s.execute(
            text("SELECT uuidv7() FROM generate_series(1, :n) ORDER BY 1"), {"n": count}
        )
        return list(got.scalars())

    new_groups = [g for g in groups if g.family_id is None]
    given = {g.family_no for g in new_groups if g.family_no}
    numbers = iter(
        await free_numbers(
            db, "family", "FAM", "families", len(new_groups) - len(given), 5, avoid=given
        )
    )
    family_ids = iter(await new_ids(len(new_groups)))
    typed = {b.admission_no for b in bodies.values() if b.admission_no}
    admissions = iter(
        await free_numbers(db, "admission", "STU", "students", len(rows) - len(typed), avoid=typed)
    )
    student_ids = dict(zip(bodies, await new_ids(len(rows)), strict=True))
    guardian_ids = iter(await new_ids(sum(len(b.guardians) for b in bodies.values())))

    of_family: dict[UUID, list[Guardian]] = {}
    for g in school.guardians:
        of_family.setdefault(g.family_id, []).append(g)

    families: list[dict[str, Any]] = []
    guardians: list[dict[str, Any]] = []
    students: list[dict[str, Any]] = []
    links: list[dict[str, Any]] = []
    for group in groups:
        family_id = group.family_id
        if family_id is None:
            family_id = next(family_ids)
            lead = next(b for r in group.rows if (b := r.body) and b.guardians)
            families.append(
                {
                    "id": family_id,
                    "no": group.family_no or next(numbers),
                    "phone": lead.guardians[0].phone,
                    "address": next(
                        (
                            r.body.family_address
                            for r in group.rows
                            if r.body and r.body.family_address
                        ),
                        None,
                    ),
                }
            )
        everyone: list[UUID] = []
        book = GuardianBook()
        for old in of_family.get(family_id, []):
            everyone.append(old.id)
            book.add(old.id, old.first_name, old.last_name, old.relation, old.phone, old.cnic)
        primary: dict[int, UUID] = {}
        for row in group.rows:
            for entry in bodies[row.raw.n].guardians:
                who = (entry.first_name, entry.last_name, entry.relation, entry.phone, entry.cnic)
                gid = book.find(*who)
                if gid is None:
                    gid = next(guardian_ids)
                    book.add(gid, *who)
                    everyone.append(gid)
                    guardians.append(
                        {
                            "id": gid,
                            "family_id": family_id,
                            **entry.model_dump(exclude={"is_primary"}),
                        }
                    )
                primary[row.raw.n] = gid
        for row in group.rows:
            n = row.raw.n
            body = bodies[n]
            students.append(
                {
                    **body.model_dump(include=set(StudentFields.model_fields)),
                    "id": student_ids[n],
                    "branch_id": imp.branch_id,
                    "admission_no": body.admission_no or next(admissions),
                    "family_id": family_id,
                }
            )
            own = primary.get(n, everyone[0] if everyone else None)
            links += [
                {"student_id": student_ids[n], "guardian_id": gid, "is_primary": gid == own}
                for gid in everyone
            ]

    used = {section: set(taken) for section, taken in school.rolls.items()}
    for row in rows:
        roll = bodies[row.raw.n].roll_no
        if row.section_id and roll:
            used.setdefault(row.section_id, set()).add(roll)
    highest = {section: max(taken, default=0) for section, taken in used.items()}
    enrollments: list[dict[str, Any]] = []
    for row in rows:
        if row.section_id is None:
            continue
        roll = bodies[row.raw.n].roll_no
        if roll is None:
            highest[row.section_id] = roll = highest.get(row.section_id, 0) + 1
        enrollments.append(
            {
                "student_id": student_ids[row.raw.n],
                "session_id": imp.session_id,
                "section_id": row.section_id,
                "roll_no": roll,
            }
        )

    for sql, params in (
        (INSERT_FAMILY, families),
        (INSERT_GUARDIAN, guardians),
        (INSERT_STUDENT, students),
        (INSERT_LINK, links),
        (INSERT_ENROLLMENT, enrollments),
    ):
        if params:
            await s.execute(text(sql), params)
    return Summary(
        imported=len(students),
        skipped=totals.skipped,
        errors=totals.errors,
        families_created=len(families),
        guardians_created=len(guardians),
    )


async def purge_expired(engine: AsyncEngine) -> int:
    """Clear the rows of uploads older than 7 days in every school (worker, fss_app, RLS)."""
    async with engine.begin() as conn:
        # the SECURITY DEFINER list of school ids made for the fee check (migration 0015)
        ids = list((await conn.execute(text("SELECT fee_check_school_ids()"))).scalars())
    cleared = 0
    for tenant_id in ids:
        try:
            async with engine.begin() as conn:
                await set_job_context(conn, tenant_id)
                cleared += (await conn.execute(text(_EXPIRE))).rowcount
        except Exception as exc:  # one school's failure must not keep the others' rows
            logger.error(
                "student import cleanup failed for school %s (%s)", tenant_id, type(exc).__name__
            )
    return cleared
