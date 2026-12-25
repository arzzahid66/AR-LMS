"""The check of an uploaded student CSV: parsing, field rules, duplicates and families.

Pure Python over a snapshot of ONE school (loaded under RLS by imports.py), so it can run off
the event loop. Nothing here writes. Issue messages never repeat a value from the file.
"""

import csv
import io
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ValidationError

from app.core.csvfile import safe_cell
from app.modules.students.people import GuardianIn, StudentCreate

MAX_BYTES = 2 * 1024 * 1024
MAX_ROWS = 2000
MAX_MATCHES = 10  # per row: one office phone typed on every row must not mean rows x rows
MAX_CELL = 500  # characters; checked before any normalising (which is quadratic on some text)
MAX_FAMILY_ROWS = 12  # rows of one file in one family
MAX_FAMILY_GUARDIANS = 12  # existing and new together: every child is linked to every one
# One name in one file with more birth dates / phones / CNICs than this: hidden students matched
# that way are left out (it would let a branch user guess them). Common names are normal.
MAX_GUESSES = 5
# what people type in a cell they have nothing for
PLACEHOLDERS = {"-", "--", "---", ".", "n/a", "na", "n.a", "n.a.", "nil", "none", "null"}

COLUMNS = (
    "admission_no",
    "first_name",
    "last_name",
    "gender",
    "date_of_birth",
    "admitted_on",
    "class",
    "section",
    "roll_no",
    "guardian_name",
    "relation",
    "phone",
    "cnic",
    "family_no",
    "address",
)
PROBLEMS = "problems"  # added by errors.csv; ignored when that file comes back
EXAMPLE = (
    "",
    "Example",
    "(delete this row)",
    "male",
    "2015-03-25",
    "01/04/2026",
    "Grade 1",
    "A",
    "",
    "Example Parent",
    "father",
    "0300-0000000",
    "00000-0000000-0",
    "",
    "House 1, Street 1",
)

# the same patterns and relation list as the web form (apps/web/lib/students/schemas.ts)
_PHONE = re.compile(r"[0-9+\-\s()]{7,30}")
_CNIC = re.compile(r"\d{5}-?\d{7}-?\d")
_RELATIONS = ("father", "mother", "guardian", "other")


class FileError(ValueError):
    """The whole file is unusable; the message is shown to the person."""


@dataclass
class Raw:
    n: int  # spreadsheet row (the header is row 1)
    v: list[str]  # one value per COLUMNS
    extra: bool = False  # filled cells beyond the header


def _unescape(value: str) -> str:
    """Undo the apostrophe our own CSV downloads put before a would-be formula."""
    if value.startswith("'") and safe_cell(value[1:]) == value:
        return value[1:]
    return value


def _clean(column: str, value: str) -> str:
    """A placeholder (N/A, -, nil, 0, a CNIC of one repeated digit) is an empty cell."""
    if value.casefold() in PLACEHOLDERS or re.fullmatch(r"[0\s-]+", value):
        return ""
    if column == "cnic" and _CNIC.fullmatch(value) and len(set(value) - {"-"}) == 1:
        return ""
    return value


EXAMPLE_ROW = [_clean(c, v) for c, v in zip(COLUMNS, EXAMPLE, strict=True)]


def _cell(cells: list[str], at: int, row_no: int, column: str) -> str:
    value = cells[at].strip() if at < len(cells) else ""
    # one more than the limit: the apostrophe our own download may have added
    if len(value) <= MAX_CELL + 1:
        value = _unescape(value).strip()
    if len(value) > MAX_CELL:
        raise FileError(f"row {row_no}: the {column} cell is longer than {MAX_CELL} characters")
    return _clean(column, value)


def parse_date(value: str) -> date | None:
    """YYYY-MM-DD or DD/MM/YYYY, never guessed otherwise."""
    iso = re.fullmatch(r"([0-9]{4})-([0-9]{2})-([0-9]{2})", value)
    local = re.fullmatch(r"([0-9]{2})/([0-9]{2})/([0-9]{4})", value)
    try:
        if iso:
            return date(int(iso[1]), int(iso[2]), int(iso[3]))
        if local:
            return date(int(local[3]), int(local[2]), int(local[1]))
    except ValueError:
        pass
    return None


def parse_file(content: bytes) -> list[Raw]:
    if content.startswith(b"PK\x03\x04") or content.startswith(b"\xd0\xcf\x11\xe0"):
        raise FileError("this is an Excel file: save it as 'CSV UTF-8' and upload that")
    try:
        decoded = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise FileError("the file is not UTF-8: in Excel save it as 'CSV UTF-8'") from None
    if "\x00" in decoded:
        raise FileError("the file is not a text CSV file")
    reader = csv.reader(io.StringIO(decoded, newline=""), strict=True)
    record = 0
    out: list[Raw] = []
    try:
        header = next(reader, None)
        record = 1
        if header is None or not any(h.strip() for h in header):
            raise FileError("the file is empty or has no header row")
        names = [h.strip().lower() for h in header]
        while names and not names[-1]:
            names.pop()
        index = {name: i for i, name in enumerate(names)}
        missing = [c for c in COLUMNS if c not in index]
        unknown = len([n for n in names if n not in COLUMNS and n != PROBLEMS])
        if missing or unknown or len(index) != len(names):
            detail = f"; missing: {', '.join(missing)}" if missing else ""
            raise FileError("wrong column headers: use the template" + detail)
        for cells in reader:
            record += 1
            if not any(c.strip() for c in cells):
                continue
            if len(out) == MAX_ROWS:
                raise FileError(f"the file has more than {MAX_ROWS} rows: split it")
            values = [_cell(cells, index[c], record, c) for c in COLUMNS]
            out.append(Raw(record, values, any(c.strip() for c in cells[len(names) :])))
    except csv.Error as exc:
        reason = "a cell is too long" if "field larger" in str(exc) else "broken quotes"
        raise FileError(f"row {record + 1}: the file cannot be read ({reason})") from None
    if not out:
        raise FileError("the file has no student rows")
    return out


# ---------------------------------------------------------------- the school, as loaded


@dataclass
class Person:
    """An existing student with what duplicate detection needs."""

    id: UUID
    family_id: UUID
    branch_id: UUID
    admission_no: str
    first_name: str
    last_name: str | None
    dob: date | None


@dataclass
class Guardian:
    id: UUID
    family_id: UUID
    first_name: str
    last_name: str | None
    relation: str
    phone: str | None
    cnic: str | None


@dataclass
class Family:
    id: UUID
    family_no: str
    primary_phone: str | None


@dataclass
class Section:
    id: UUID
    class_name: str
    name: str | None
    capacity: int | None


@dataclass
class Snapshot:
    students: list[Person]
    guardians: list[Guardian]
    links: list[tuple[UUID, UUID]]  # (student_id, guardian_id)
    families: list[Family]
    sections: list[tuple[str, Section | None]]  # (class name, section) of the chosen branch
    enrolled: dict[UUID, int]  # section -> students enrolled in the chosen session
    rolls: dict[UUID, set[int]]  # section -> roll numbers in use in the chosen session
    view: set[UUID] | None  # branches of the user for students.view (None = all)
    manage: set[UUID] | None  # for students.manage
    hidden_branches: bool = False  # the school has branches outside `view`


# ---------------------------------------------------------------- the result


class Issue(BaseModel):
    column: str
    code: str
    message: str


class Match(BaseModel):
    """A possible duplicate. `visible` false: a student the user may not see, no details."""

    row_no: int | None = None  # another row of this file
    admission_no: str | None = None  # a student of the school
    name: str | None = None
    visible: bool = True
    reason: Literal["name_dob", "name_phone", "name_cnic", "name_family", "hidden"]


class Suggestion(BaseModel):
    """Only the phone is the same: the person decides whether to join that family."""

    family_no: str | None = None
    row_no: int | None = None


class FamilyPlan(BaseModel):
    kind: Literal["none", "new", "existing"] = "none"
    family_no: str | None = None  # existing, or the number the file gives a new family
    with_rows: list[int] = []  # other rows of the file in the same family
    suggestion: Suggestion | None = None
    join: bool = False


Decision = Literal["skip", "new"]


@dataclass
class Row:
    raw: Raw
    issues: list[Issue] = field(default_factory=list)
    matches: list[Match] = field(default_factory=list)
    seen: list[str] = field(default_factory=list)  # match signature a decision is made against
    decision: Decision | None = None
    body: StudentCreate | None = None  # parsed student + guardian
    section_id: UUID | None = None
    plan: FamilyPlan = field(default_factory=FamilyPlan)
    suggest_key: str | None = None

    @property
    def status(self) -> Literal["ready", "error", "duplicate"]:
        if self.issues:
            return "error"
        return "duplicate" if self.matches else "ready"

    @property
    def wanted(self) -> bool:
        """Still a candidate: no error and not skipped."""
        return not self.issues and self.decision != "skip"

    def error(self, column: str, code: str, message: str) -> None:
        self.issues.append(Issue(column=column, code=code, message=message))


@dataclass
class Group:
    """One family to create or join, with the rows that go into it."""

    family_id: UUID | None
    family_no: str | None
    rows: list[Row]


@dataclass
class Result:
    rows: list[Row]
    groups: list[Group]
    limited: bool = False  # hidden matches of common names were left out


# ---------------------------------------------------------------- normalising


def name_key(*parts: str | None) -> str:
    joined = " ".join(p for p in parts if p)
    return " ".join(unicodedata.normalize("NFC", joined).casefold().split())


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


class GuardianBook:
    """The guardians of one family, to tell whether a row names one of them again: the same
    CNIC, or the same name and phone (relation when neither has a phone) unless the CNICs
    differ."""

    def __init__(self) -> None:
        self.by_cnic: dict[tuple[str, str], UUID] = {}
        self.by_name: dict[tuple[str, str], tuple[UUID, str]] = {}

    def add(
        self,
        guardian_id: UUID,
        first: str,
        last: str | None,
        relation: str,
        phone: str | None,
        cnic: str | None,
    ) -> None:
        number = cnic_key(cnic)
        if number:
            self.by_cnic.setdefault((number, name_key(first, last)), guardian_id)
        key = (name_key(first, last), phone_key(phone) or relation.casefold())
        self.by_name.setdefault(key, (guardian_id, number))

    def find(
        self, first: str, last: str | None, relation: str, phone: str | None, cnic: str | None
    ) -> UUID | None:
        number = cnic_key(cnic)
        if number and (same := self.by_cnic.get((number, name_key(first, last)))):
            return same
        key = (name_key(first, last), phone_key(phone) or relation.casefold())
        found, other = self.by_name.get(key, (None, ""))
        return None if number and other else found


# ---------------------------------------------------------------- field rules

_API_COLUMNS = {
    "admission_no": "admission_no",
    "first_name": "first_name",
    "last_name": "last_name",
    "family_address": "address",
    "roll_no": "roll_no",
}


def _date(row: Row, column: str, value: str) -> date | None:
    day = parse_date(value)
    if value and day is None:
        row.error(column, "date", "use a real date as YYYY-MM-DD or DD/MM/YYYY")
    return day


def _model_errors(row: Row, exc: ValidationError, prefix: str = "") -> None:
    for e in exc.errors(include_input=False, include_url=False):
        name = str(e["loc"][-1])
        column = "guardian_name" if prefix and name.endswith("_name") else _API_COLUMNS.get(name)
        limit = (e.get("ctx") or {}).get("max_length")
        if e["type"] == "string_too_long":
            row.error(column or name, "too_long", f"too long (at most {limit} characters)")
        else:
            row.error(column or name, "invalid", "is missing or not valid")


def check_fields(row: Row) -> None:
    v = dict(zip(COLUMNS, row.raw.v, strict=True))
    if row.raw.v == EXAMPLE_ROW:
        row.error("first_name", "example", "this is the example row of the template: delete it")
    if row.raw.extra:
        row.error("address", "extra_cells", "the row has more cells than the header")
    if not v["first_name"]:
        row.error("first_name", "required", "is required")
    gender = v["gender"].lower()
    if gender not in ("", "male", "female", "other"):
        row.error("gender", "choice", "use male, female or other, or leave it empty")
        gender = ""
    dob = _date(row, "date_of_birth", v["date_of_birth"])
    admitted_on = _date(row, "admitted_on", v["admitted_on"])
    roll_no = None
    if v["roll_no"]:
        if re.fullmatch(r"[0-9]{1,4}", v["roll_no"]) and int(v["roll_no"]) > 0:
            roll_no = int(v["roll_no"])
        else:
            row.error("roll_no", "roll_no", "use a whole number from 1 to 9999")
    if v["phone"] and not _PHONE.fullmatch(v["phone"]):
        row.error("phone", "phone", "not a phone number (digits, +, -, spaces; 7 to 30)")
    if v["cnic"] and not _CNIC.fullmatch(v["cnic"]):
        row.error("cnic", "cnic", "use 13 digits, like 12345-1234567-1")
    relation = v["relation"].lower()
    if relation and relation not in _RELATIONS:
        row.error("relation", "choice", "use father, mother, guardian or other")
    guardians: list[GuardianIn] = []
    if v["guardian_name"]:
        first, _, rest = v["guardian_name"].partition(" ")
        if not relation:
            row.error("relation", "required", "is required with a guardian name")
        else:
            try:
                guardians.append(
                    GuardianIn(
                        first_name=first,
                        last_name=rest.strip() or None,
                        relation=relation[:30],
                        phone=v["phone"][:30] or None,
                        cnic=v["cnic"][:20] or None,
                        is_primary=True,
                    )
                )
            except ValidationError as exc:
                _model_errors(row, exc, "guardian")
    elif relation or v["phone"] or v["cnic"]:
        row.error("guardian_name", "required", "is required with a relation, phone or CNIC")
    if len(v["family_no"]) > 40:
        row.error("family_no", "too_long", "too long (at most 40 characters)")
    try:
        row.body = StudentCreate(
            admission_no=v["admission_no"] or None,
            first_name=v["first_name"] or "-",
            last_name=v["last_name"] or None,
            gender=gender or None,
            dob=dob,
            admitted_on=admitted_on,
            roll_no=roll_no,
            family_address=v["address"] or None,
            guardians=guardians,
        )
    except ValidationError as exc:
        _model_errors(row, exc)


class _Sections:
    """The branch's classes and sections by name, normalised once for the whole file."""

    def __init__(self, sections: list[tuple[str, Section | None]]) -> None:
        self.classes: dict[str, set[str]] = {}  # normalised -> class names
        self.sections: dict[str, list[Section]] = {}  # class name -> its sections
        for class_name, section in sections:
            self.classes.setdefault(name_key(class_name), set()).add(class_name)
            own = self.sections.setdefault(class_name, [])
            if section:
                own.append(section)
        self.named: dict[str, dict[str, list[Section]]] = {}
        for class_name, own in self.sections.items():
            keys = self.named[class_name] = {}
            for section in own:
                keys.setdefault(name_key(section.name), []).append(section)


def _check_section(row: Row, school: _Sections) -> None:
    v = dict(zip(COLUMNS, row.raw.v, strict=True))
    class_name, section_name = v["class"], v["section"]
    if not class_name and not section_name:
        if v["roll_no"]:
            row.error("roll_no", "needs_section", "give a class and section, or no roll number")
        return
    if not class_name or not section_name:
        column = "class" if not class_name else "section"
        row.error(column, "required", "give both the class and the section, or neither")
        return
    classes = (
        {class_name}
        if class_name in school.sections
        else school.classes.get(name_key(class_name), set())
    )
    if len(classes) != 1:
        row.error("class", "unknown_class", "no such class in this branch")
        return
    found = next(iter(classes))
    named = [s for s in school.sections[found] if s.name == section_name] or school.named[
        found
    ].get(name_key(section_name), [])
    if len(named) != 1:
        row.error("section", "unknown_section", "no such section in this class")
        return
    row.section_id = named[0].id


# ---------------------------------------------------------------- duplicates


def _can_see(scope: set[UUID] | None, branch_id: UUID) -> bool:
    return scope is None or branch_id in scope


def _check_admission_numbers(rows: list[Row], school: Snapshot) -> None:
    used = {p.admission_no for p in school.students}
    counts: dict[str, int] = {}
    for row in rows:
        if number := row.raw.v[0]:
            counts[number] = counts.get(number, 0) + 1
    for row in rows:
        number = row.raw.v[0]
        if number in used:
            row.error("admission_no", "taken", "already used in this school")
        elif number and counts[number] > 1:
            row.error("admission_no", "twice", "used more than once in this file")


def _keys(
    first: str,
    last: str | None,
    dob: date | None,
    phones: list[str],
    cnics: list[str],
    family_no: str,
) -> list[tuple[str, str, str]]:
    """(reason, ...) keys; two students sharing one of them are possible duplicates."""
    out: list[tuple[str, str, str]] = []
    if dob:
        out.append(("name_dob", name_key(first, last), dob.isoformat()))
    out += [("name_cnic", name_key(first), c) for c in cnics if c]
    out += [("name_phone", name_key(first), p) for p in phones if p]
    if family_no:
        out.append(("name_family", name_key(first, last), family_no))
    return out


def _find_duplicates(rows: list[Row], school: Snapshot) -> bool:
    guardians = {g.id: g for g in school.guardians}
    of_student: dict[UUID, list[Guardian]] = {}
    for student_id, guardian_id in school.links:
        of_student.setdefault(student_id, []).append(guardians[guardian_id])
    family_numbers = {f.id: f.family_no for f in school.families}
    existing: dict[tuple[str, str, str], list[Person]] = {}
    for p in school.students:
        own = of_student.get(p.id, [])
        for key in _keys(
            p.first_name,
            p.last_name,
            p.dob,
            [phone_key(g.phone) for g in own],
            [cnic_key(g.cnic) for g in own],
            family_numbers.get(p.family_id, ""),
        ):
            existing.setdefault(key, []).append(p)

    in_file: dict[tuple[str, str, str], list[Row]] = {}
    row_keys: list[tuple[Row, list[tuple[str, str, str]]]] = []
    for row in rows:
        if row.issues or row.body is None:
            continue
        body = row.body
        keys = _keys(
            body.first_name,
            body.last_name,
            body.dob,
            [phone_key(row.raw.v[COLUMNS.index("phone")])],
            [cnic_key(row.raw.v[COLUMNS.index("cnic")])],
            row.raw.v[COLUMNS.index("family_no")],
        )
        row_keys.append((row, keys))
        for key in keys:
            in_file.setdefault(key, []).append(row)

    # decided from the file alone, so neither the answer nor the flag depends on hidden students
    values: dict[tuple[str, str], set[str]] = {}
    for reason_, name_, value in in_file:
        values.setdefault((reason_, name_), set()).add(value)
    # and the other way round: one known phone or CNIC with many first names
    names: dict[tuple[str, str], set[str]] = {}
    for reason_, name_, value in in_file:
        if reason_ in ("name_phone", "name_cnic"):
            names.setdefault((reason_, value), set()).add(name_)
    unshown: set[tuple[str, str]] = set()  # (reason, name)
    unshown_values: set[tuple[str, str]] = set()  # (reason, phone or CNIC)
    if school.hidden_branches:
        unshown = {key for key, seen in values.items() if len(seen) > MAX_GUESSES}
        unshown_values = {key for key, seen in names.items() if len(seen) > MAX_GUESSES}

    for row, keys in row_keys:
        found: dict[str, Match] = {}
        for key in keys:
            reason: Any = key[0]
            for p in existing.get(key, []):
                if len(found) >= MAX_MATCHES:
                    break
                if (sig := f"s:{p.id}") in found:
                    continue
                visible = _can_see(school.view, p.branch_id)
                if not visible and (key[:2] in unshown or (key[0], key[2]) in unshown_values):
                    continue
                if visible:
                    name = " ".join(x for x in (p.first_name, p.last_name) if x)
                    found[sig] = Match(admission_no=p.admission_no, name=name, reason=reason)
                else:
                    found[sig] = Match(visible=False, reason="hidden")
            for other in in_file.get(key, []):
                if len(found) >= MAX_MATCHES:
                    break
                if other is not row and (sig := f"r:{other.raw.n}") not in found:
                    found[sig] = Match(row_no=other.raw.n, reason=reason)
        row.matches = list(found.values())
        row.seen = sorted(found)
    return bool(unshown or unshown_values)


# ---------------------------------------------------------------- class places


def _check_places(rows: list[Row], school: Snapshot) -> None:
    """Capacity and roll numbers, in file order, against the chosen session."""
    capacity = {s.id: s.capacity for _, s in school.sections if s}
    count = dict(school.enrolled)
    rolls = {section: set(used) for section, used in school.rolls.items()}
    for row in rows:
        section = row.section_id
        if not row.wanted or section is None or row.body is None:
            continue
        limit = capacity[section]
        roll = row.body.roll_no
        used = rolls.setdefault(section, set())
        if limit is not None and count.get(section, 0) >= limit:
            row.error("section", "section_full", "the section is full")
        elif roll is not None and roll in used:
            row.error("roll_no", "roll_taken", "this roll number is already taken in the section")
        else:
            count[section] = count.get(section, 0) + 1
            if roll is not None:
                used.add(roll)


# ---------------------------------------------------------------- families


class _Union:
    def __init__(self) -> None:
        self.parent: dict[int, int] = {}

    def find(self, x: int) -> int:
        while (p := self.parent.setdefault(x, x)) != x:
            self.parent[x] = self.parent[p]
            x = p
        return x

    def join(self, a: int, b: int) -> None:
        self.parent[self.find(a)] = self.find(b)


def _guardian_count(existing: list[Guardian], rows: list[Row]) -> int:
    book = GuardianBook()
    for g in existing:
        book.add(g.id, g.first_name, g.last_name, g.relation, g.phone, g.cnic)
    count = len(existing)
    for row in rows:
        for entry in row.body.guardians if row.body else []:
            who = (entry.first_name, entry.last_name, entry.relation, entry.phone, entry.cnic)
            if book.find(*who) is None:
                book.add(UUID(int=count), *who)  # any id: only the count matters
                count += 1
    return count


def _find_families(rows: list[Row], school: Snapshot, joins: dict[int, str]) -> list[Group]:
    by_id = {f.id: f for f in school.families}
    by_no = {f.family_no: f.id for f in school.families}
    # a family is usable when it has a student in the user's branches, or none at all (the
    # create form's rule, people._family_visible)
    branches: dict[UUID, set[UUID]] = {}
    for p in school.students:
        branches.setdefault(p.family_id, set()).add(p.branch_id)
    manage = school.manage
    usable = {
        f.id
        for f in school.families
        if manage is None
        or (bool(manage) and (f.id not in branches or bool(branches[f.id] & manage)))
    }
    by_cnic: dict[str, set[UUID]] = {}
    by_phone: dict[str, set[UUID]] = {}
    for g in school.guardians:
        if key := cnic_key(g.cnic):
            by_cnic.setdefault(key, set()).add(g.family_id)
        if key := phone_key(g.phone):
            by_phone.setdefault(key, set()).add(g.family_id)
    for f in school.families:
        if key := phone_key(f.primary_phone):
            by_phone.setdefault(key, set()).add(f.id)

    of_family: dict[UUID, list[Guardian]] = {}
    school_names: dict[str, set[str]] = {}  # CNIC -> guardian names, in usable families
    for g in school.guardians:
        of_family.setdefault(g.family_id, []).append(g)
        if g.family_id in usable and (key := cnic_key(g.cnic)):
            school_names.setdefault(key, set()).add(name_key(g.first_name, g.last_name))

    union = _Union()
    anchors: dict[int, set[UUID]] = {}
    candidates = [r for r in rows if r.wanted and r.body is not None]
    number_at = COLUMNS.index("family_no")
    cnic_at, phone_at = COLUMNS.index("cnic"), COLUMNS.index("phone")
    first_row: dict[str, int] = {}
    file_names: dict[str, set[str]] = {}
    for row in candidates:
        if (key := cnic_key(row.raw.v[cnic_at])) and row.body and row.body.guardians:
            lead = row.body.guardians[0]
            file_names.setdefault(key, set()).add(name_key(lead.first_name, lead.last_name))
    for row in candidates:
        n, number, cnic = row.raw.n, row.raw.v[number_at], cnic_key(row.raw.v[cnic_at])
        own: set[UUID] = set()
        if number in by_no:
            if by_no[number] in usable:
                own.add(by_no[number])
            else:
                row.error("family_no", "family_hidden", "you cannot add to this family")
        matched = by_cnic.get(cnic, set())
        if matched - usable:
            row.error("cnic", "family_hidden", "belongs to a family you cannot add to")
        own |= matched & usable
        if cnic and row.body and row.body.guardians:
            lead = row.body.guardians[0]
            if cnic in school_names:
                if name_key(lead.first_name, lead.last_name) not in school_names[cnic]:
                    row.error(
                        "cnic", "cnic_name", "the school has another guardian name for this CNIC"
                    )
            elif len(file_names[cnic]) > 1:
                row.error(
                    "cnic", "cnic_name", "this file gives different guardian names for this CNIC"
                )
        # a row that contradicts the school by itself is left out, so it spoils no other row
        if len(own) > 1:
            row.error("cnic", "family_conflict", "points to more than one family")
        elif number and own and by_id[next(iter(own))].family_no != number:
            row.error(
                "family_no",
                "family_conflict",
                "family number and guardian CNIC point to different families",
            )
        if row.issues:
            continue
        anchors[n] = own
        union.find(n)
        if number:
            union.join(n, first_row.setdefault(f"n:{number}", n))
        if cnic:
            union.join(n, first_row.setdefault(f"c:{cnic}", n))
    candidates = [r for r in candidates if not r.issues]

    sizes: dict[int, int] = {}
    for row in candidates:
        root = union.find(row.raw.n)
        sizes[root] = sizes.get(root, 0) + 1

    # same phone only: suggest (before any join, so a decision does not move the suggestion)
    phone_first: dict[str, Row] = {}
    phone_family: dict[str, UUID | None] = {}  # one office phone may be on thousands
    suggestions: dict[int, tuple[str, Suggestion]] = {}
    for row in candidates:
        n, phone = row.raw.n, phone_key(row.raw.v[phone_at])
        if not phone:
            continue
        if not row.raw.v[number_at] and not anchors[n] and sizes[union.find(n)] == 1:
            if phone not in phone_family:
                phone_family[phone] = min(
                    by_phone.get(phone, set()) & usable,
                    key=lambda i: by_id[i].family_no,
                    default=None,
                )
            if known := phone_family[phone]:
                suggestions[n] = (f"f:{known}", Suggestion(family_no=by_id[known].family_no))
            elif phone in phone_first:
                other = phone_first[phone].raw.n
                suggestions[n] = (f"r:{other}", Suggestion(row_no=other))
        phone_first.setdefault(phone, row)
    for row in candidates:
        n = row.raw.n
        if n not in suggestions:
            continue
        row.suggest_key, row.plan.suggestion = suggestions[n]
        if joins.get(n) == row.suggest_key:
            row.plan.join = True
            kind, _, target = row.suggest_key.partition(":")
            if kind == "f":
                anchors[n].add(UUID(target))
            else:
                union.join(n, int(target))

    members: dict[int, list[Row]] = {}
    for row in candidates:
        members.setdefault(union.find(row.raw.n), []).append(row)
    groups: list[Group] = []
    for group in members.values():
        families = set().union(*(anchors[r.raw.n] for r in group))
        numbers = {r.raw.v[number_at] for r in group if r.raw.v[number_at]}
        problem: tuple[str, str, str] | None = None
        family_id = next(iter(families), None)
        family_no = by_id[family_id].family_no if family_id else next(iter(numbers), None)
        if len(families) > 1:
            problem = ("cnic", "family_conflict", "these rows point to different families")
        elif len(numbers) > 1 or (family_id and numbers and numbers != {family_no}):
            problem = (
                "family_no",
                "family_conflict",
                "rows of the same family give different family numbers",
            )
        elif family_id is None and not any(r.body and r.body.guardians for r in group):
            problem = ("guardian_name", "required", "a new family needs at least one guardian")
        elif len(group) > MAX_FAMILY_ROWS:
            problem = (
                "family_no" if numbers else "cnic",
                "family_too_big",
                f"more than {MAX_FAMILY_ROWS} rows of the file are in one family",
            )
        elif _guardian_count(of_family.get(family_id, []) if family_id else [], group) > (
            MAX_FAMILY_GUARDIANS
        ):
            problem = (
                "guardian_name",
                "too_many_guardians",
                f"the family would have more than {MAX_FAMILY_GUARDIANS} guardians",
            )
        if problem:
            for row in group:
                row.error(*problem)
            continue
        for row in group:
            row.plan.kind = "existing" if family_id else "new"
            row.plan.family_no = family_no
            row.plan.with_rows = [r.raw.n for r in group if r is not row]
        groups.append(Group(family_id, family_no, group))
    return groups


def check(raws: list[Raw], school: Snapshot, decisions: dict[str, dict[str, Any]]) -> Result:
    """`decisions` by row number: {"duplicate": "skip"|"new", "seen": [...], "join": key}.
    A duplicate decision holds only while no match appeared that the person had not seen."""
    rows = [Row(raw) for raw in raws]
    sections = _Sections(school.sections)
    for row in rows:
        check_fields(row)
        _check_section(row, sections)
    _check_admission_numbers(rows, school)
    limited = _find_duplicates(rows, school)
    joins: dict[int, str] = {}
    for row in rows:
        made = decisions.get(str(row.raw.n), {})
        if row.matches and made.get("duplicate") and set(row.seen) <= set(made.get("seen", [])):
            row.decision = made["duplicate"]
        if made.get("join"):
            joins[row.raw.n] = made["join"]
    _check_places(rows, school)
    groups = _find_families(rows, school, joins)
    return Result(rows, groups, limited)
