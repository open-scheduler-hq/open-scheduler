"""The resource import (M10 spec §3.13): the inverse of the resource export with `headers=keys`, by its column keys
(`external_id`, `name`, `path`, `capacity`, `description`, `field.<key>`; the export's other columns are read and left
alone).

`import_resources` checks every row as the caller, through the resource and node services, in one write: all rows are
kept, or none when any row has an error or on a dry run. Inside a plugin's own write it joins it (a savepoint), so a
plugin can import and go on writing in the same transaction (M10 spec §4.1).

How a cell becomes a value:
- text as it is
- a number with `.` or `,` as its decimal mark
- a date as `YYYY-MM-DD` or `DD.MM.YYYY`
- a boolean as `true`/`false`, `yes`/`no`, `ja`/`nein` or `1`/`0`
- a select by an option's value, else its label (ignoring case); several, joined by `;`
- a `resource` by another row's match key in the file, else an existing resource's (its external id, or the
  import's unique field among the type's resources), else a resource id
- a plugin's type as JSON, else the text

Columns of `principals` and `image` fields are left alone: neither can be written from text. An empty cell clears its
field, its description or (with a unique-field match) nothing of the external id; a column the file doesn't have keeps
what's stored. A cell starting with `'` and then a character a spreadsheet would run as a formula loses the `'` (the
export's guard).

On PostgreSQL an import holds everything it is about to change before it writes its first row, in the order every write
takes its locks, and imports of one type take turns: a booking of two of its resources, or another import of them,
waits for it, and never the two for each other. What the file leaves as it is isn't held.

The tree's work is bounded, since the import holds the write while it does it: a path names at most 10 levels
(`csv.path_too_deep`), and an import makes at most 500 groups (`csv.too_many_groups` on the row that would make
more); either is its row's error, so nothing is kept."""

import json
import re
import uuid
from collections.abc import Callable, Collection, Iterator, Mapping, Sequence
from copy import copy
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any, Final, cast

import pydantic

from ..errors import Issue, SchedulerError, ValidationFailed
from ..plugins import Session, unique_key
from ..schemas import (
    IMPORT_MAX_CHARS,
    FieldDef,
    FieldType,
    ImportIssueOut,
    ImportOutcome,
    NodeIn,
    NodeOut,
    ResourceImportOut,
    ResourceImportRowOut,
    ResourceIn,
    ResourceOut,
    ResourcePatch,
    ResourceTypeOut,
)
from .csv_format import FORMULA_STARTS, parse_csv

__all__ = ["MAX_CHARS", "MAX_NEW_GROUPS", "MAX_PATH", "MAX_ROWS", "ImportTree", "hold_for_import", "import_resources"]

MAX_ROWS = 5_000
MAX_PATH: Final = 10  # names in a path
MAX_NEW_GROUPS = 500  # groups one import makes
MAX_CHARS: Final = IMPORT_MAX_CHARS
_SEPARATOR: Final = " / "  # the export's, between a path's names
_OWN: Final = ("external_id", "name", "path", "capacity", "description")
_LEFT_ALONE: Final = ("resource_id", "type", "unit", "calendar", "user_id")  # the export's, not imported
_NOT_FROM_TEXT: Final = frozenset({FieldType.PRINCIPALS.value, FieldType.IMAGE.value})
_TRUE: Final = frozenset({"true", "yes", "ja", "1"})
_FALSE: Final = frozenset({"false", "no", "nein", "0"})
_GERMAN_DATE = re.compile(r"^(\d{1,2})\.(\d{1,2})\.(\d{4})$")
_NUMBER = re.compile(r"^-?\d+(?:[.,]\d+)?$")


class _RollBack(Exception):
    def __init__(self, answer: ResourceImportOut) -> None:
        super().__init__("the import keeps nothing")
        self.answer = answer


def import_resources(
    session: Session,
    *,
    csv: str,
    resource_type_id: uuid.UUID,
    match: str,
    workspace_id: uuid.UUID | None = None,
    columns: Mapping[str, str] | None = None,
    dry_run: bool = False,
    tree: "ImportTree | None" = None,
    before: Callable[[Collection[uuid.UUID]], None] | None = None,
) -> ResourceImportOut:
    """Create and update resources of one type from a CSV file (M10 spec §3.13); see the module. A file that can't be
    read, has too many rows, or whose columns don't fit raises `ValidationFailed` (422) before any row is read; an
    unknown type or workspace, `NotFound`. A row's own problems are its outcome's `errors`.

    `tree`: `workspace_id`'s tree, for a caller that imports several types' files in one write: it is read once, and
    they share the groups one import may make. An import that kept nothing leaves groups in it that aren't there, so
    the next one needs a new `ImportTree`. Such a caller first calls `hold_for_import` with all its files.

    `before`: called once in the write, when the file is read and nothing of it is held or written yet, with the
    resources it's about to change (not those it makes): what else the caller must hold before them."""
    importer, rows = _opened(session, csv, resource_type_id, match, workspace_id, columns or {}, tree)
    try:
        with session.write(dry_run=dry_run):
            session.resources.take_import_turn([resource_type_id])
            answer = importer.run(rows, before)
            if dry_run or not answer.applied:
                raise _RollBack(answer)
    except _RollBack as back:
        return back.answer.model_copy(update={"applied": False})
    return answer


def hold_for_import(
    session: Session,
    files: Sequence[tuple[uuid.UUID | None, str]],
    *,
    workspace_id: uuid.UUID | None = None,
    match: str = "external_id",
) -> None:
    """For a caller that imports several types' files in one write, inside it and before the first: hold what all of
    them are about to change, as one import does for its own file. `files`: each file's resource type (None: one the
    write makes itself, whose resources are all new) and its text. A file that can't be read is passed over: its own
    import says what's wrong with it."""
    with session.write() as s:
        if s.get_bind().dialect.name != "postgresql":
            return  # SQLite's writes take turns as a whole
        session.resources.take_import_turn([kind for kind, _ in files if kind is not None])
        needs = _Needs(places=workspace_id is not None and any(kind is None for kind, _ in files))
        tree: ImportTree | None = None  # read once: planning leaves it as it is
        for kind, csv in files:
            if kind is None:
                continue
            try:
                importer, rows = _opened(session, csv, kind, match, workspace_id, {}, tree)
            except SchedulerError:
                continue
            importer.add_needs(importer.planned(rows), needs)
            tree = importer.tree
        needs.hold(session, workspace_id)


def _opened(
    session: Session,
    csv: str,
    resource_type_id: uuid.UUID,
    match: str,
    workspace_id: uuid.UUID | None,
    columns: Mapping[str, str],
    tree: "ImportTree | None",
) -> "tuple[_Import, list[list[str]]]":
    """The file read as far as its header, and its rows; `ValidationFailed` or `NotFound` as `import_resources` says."""
    if len(csv) > MAX_CHARS:
        raise ValidationFailed([Issue("csv.too_large", ("csv",), {"limit": MAX_CHARS})])
    try:
        header, rows = parse_csv(csv)
    except ValueError:
        raise ValidationFailed([Issue("csv.malformed", ("csv",))]) from None
    if len(rows) > MAX_ROWS:
        raise ValidationFailed([Issue("csv.too_many_rows", ("csv",), {"limit": MAX_ROWS})])
    kind = session.resource_types.get(resource_type_id)
    if workspace_id is not None:
        session.workspaces.get(workspace_id)
    defs = {d.key: d for d in kind.field_defs}
    names = _columns(header, columns, defs)
    _check_match(match, defs, names)
    return _Import(session, kind, defs, match, names, workspace_id, tree), rows


# --- columns ---------------------------------------------------------------------------------------------------------


def _columns(header: Sequence[str], mapping: Mapping[str, str], defs: Mapping[str, FieldDef]) -> list[str | None]:
    """Each file column's import column (`name`, `field.<key>`, …), or None for one that's read and left alone."""
    issues: list[Issue] = []
    found: list[str | None] = []
    seen: set[str] = set()
    for title in header:
        mapped = mapping.get(title, mapping.get(title.strip()))
        given = (mapped if mapped is not None else title).strip()
        where: tuple[str | int, ...] = ("columns", title) if mapped is not None else ("csv",)
        name: str | None
        if given.lower() in _OWN:
            name = given.lower()
        elif given.lower() in _LEFT_ALONE:
            name = None
        elif given.startswith("field.") and given[6:].strip() in defs:
            key = given[6:].strip()
            name = None if defs[key].type in _NOT_FROM_TEXT else f"field.{key}"
        else:
            issues.append(Issue("csv.unknown_column", where, {"column": given}))
            found.append(None)
            continue
        if name is not None and name in seen:
            issues.append(Issue("csv.duplicate_column", where, {"column": name}))
        if name is not None:
            seen.add(name)
        found.append(name)
    for unused in sorted(set(mapping) - set(header) - {t.strip() for t in header}):
        issues.append(Issue("csv.unknown_column", ("columns", unused), {"column": unused}))
    if "name" not in seen:
        issues.append(Issue("csv.missing_column", ("csv",), {"column": "name"}))
    if issues:
        raise ValidationFailed(issues)
    return found


def _check_match(match: str, defs: Mapping[str, FieldDef], names: Sequence[str | None]) -> None:
    if match != "external_id":
        definition = defs.get(match)
        if definition is None or not definition.unique:
            raise ValidationFailed([Issue("value.invalid", ("match",), {"reason": "not_unique_field"})])
    column = "external_id" if match == "external_id" else f"field.{match}"
    if column not in names:
        raise ValidationFailed([Issue("csv.missing_column", ("csv",), {"column": column})])


# --- one row ---------------------------------------------------------------------------------------------------------


@dataclass
class _Row:
    number: int
    cells: dict[str, str]  # by import column, trimmed and unguarded
    key: str = ""
    folded: str = ""
    errors: list[ImportIssueOut] = field(default_factory=list[ImportIssueOut])
    seen: ResourceOut | None = None  # the matched resource, as the caller sees it
    resource_id: uuid.UUID | None = None
    outcome: ImportOutcome = "create"
    values: dict[str, object] = field(default_factory=dict[str, object])  # field columns; None clears
    refs: dict[str, str] = field(default_factory=dict[str, str])  # field key → the folded key of a row of the file


def _unguarded(text: str) -> str:
    text = text.strip()
    return text[1:] if text.startswith("'") and text[1:].startswith(FORMULA_STARTS) else text


def _issue(code: str, column: str | None, **params: object) -> ImportIssueOut:
    return ImportIssueOut(code=code, column=column, params=dict(params))


def _number(text: str) -> int | float | None:
    if not _NUMBER.match(text):
        return None
    try:
        value = Decimal(text.replace(",", "."))
    except InvalidOperation:
        return None
    return int(value) if value == value.to_integral_value() else float(value)


def _date(text: str) -> str | None:
    if found := _GERMAN_DATE.match(text):
        day, month, year = (int(part) for part in found.groups())
    else:
        try:
            return date.fromisoformat(text).isoformat()
        except ValueError:
            return None
    try:
        return date(year, month, day).isoformat()
    except ValueError:
        return None


def _option(definition: FieldDef, text: str) -> str | None:
    options = definition.options or []
    for option in options:
        if option.value == text:
            return option.value
    folded = text.casefold()
    return next((o.value for o in options if o.label.casefold() == folded or o.value.casefold() == folded), None)


def _value(definition: FieldDef, text: str) -> object:
    """The cell's value for the field; `ValueError` when it doesn't read as one. A `resource` cell is resolved later."""
    match definition.type:
        case FieldType.TEXT | FieldType.RESOURCE:
            return text
        case FieldType.NUMBER:
            number = _number(text)
            if number is None:
                raise ValueError("number")
            return number
        case FieldType.BOOLEAN:
            if text.lower() in _TRUE:
                return True
            if text.lower() in _FALSE:
                return False
            raise ValueError("boolean")
        case FieldType.DATE:
            day = _date(text)
            if day is None:
                raise ValueError("date")
            return day
        case FieldType.SELECT:
            parts = [part.strip() for part in text.split(";")] if definition.multiple else [text]
            chosen = [_option(definition, part) for part in parts if part]
            if any(value is None for value in chosen):
                raise ValueError("option")
            return chosen if definition.multiple else chosen[0]
        case _:
            try:
                return cast(object, json.loads(text))
            except ValueError:
                return text


# --- the import ------------------------------------------------------------------------------------------------------


@dataclass
class _Needs:
    """What an import is about to change: the resources, the types it writes values of and those it writes unique
    values of, and whether it places any resource in the workspace's tree."""

    resources: set[uuid.UUID] = field(default_factory=set[uuid.UUID])
    types: set[uuid.UUID] = field(default_factory=set[uuid.UUID])
    unique: set[uuid.UUID] = field(default_factory=set[uuid.UUID])
    places: bool = False

    def hold(self, session: Session, workspace_id: uuid.UUID | None) -> set[uuid.UUID]:
        """Hold it all until the write ends; the types deleted meanwhile."""
        return session.resources.hold_for_import(
            self.resources,
            type_ids=self.types,
            unique_type_ids=self.unique,
            workspace_id=workspace_id if self.places else None,
        )


class _Import:
    def __init__(
        self,
        session: Session,
        kind: ResourceTypeOut,
        defs: Mapping[str, FieldDef],
        match: str,
        names: Sequence[str | None],
        workspace_id: uuid.UUID | None,
        tree: "ImportTree | None",
    ) -> None:
        self.session, self.kind, self.defs = session, kind, defs
        self.match, self.names, self.workspace_id = match, names, workspace_id
        self.match_column = "external_id" if match == "external_id" else f"field.{match}"
        self.match_def = defs.get(match)
        self.by_key: dict[str, _Row] = {}
        self.known: dict[str, ResourceOut] = {}  # the resources the file's keys and references name, by folded key
        self.tree = tree

    def fold(self, key: str) -> str:
        """How two match keys compare: as the unique field compares its stored values, so a key reads as that field's
        value first (`01.02.2026` as `2026-02-01`, an option's label as its value); external ids exactly."""
        if self.match_def is None:
            return key
        try:
            value = _value(self.match_def, key)
        except ValueError:
            value = key  # not a value of the field: it matches nothing stored, and its row says why
        return unique_key(self.match_def, value)

    def run(
        self, raw_rows: Sequence[Sequence[str]], before: Callable[[Collection[uuid.UUID]], None] | None
    ) -> ResourceImportOut:
        rows = self.planned(raw_rows)
        needs = _Needs()
        self.add_needs(rows, needs)
        if before is not None:
            before(needs.resources)
        gone = self.kind.id in needs.hold(self.session, self.workspace_id)
        if gone or any(row.errors for row in rows):
            self.write_each(rows, gone=gone)
        elif not self.write_together(rows):
            rows = self.planned(raw_rows)
            self.write_each(rows, gone=False)
        answer = [
            ResourceImportRowOut(
                row=row.number,
                outcome="error" if row.errors else row.outcome,
                resource_id=row.resource_id,
                errors=row.errors,
            )
            for row in rows
        ]
        return ResourceImportOut(applied=not any(row.errors for row in rows), rows=answer)

    def write_each(self, rows: Sequence[_Row], *, gone: bool) -> None:
        """Write the rows one after another, each that can be: when something is refused, every row says what's wrong
        with it. `gone`: their type was deleted meanwhile."""
        for row in self.ordered(rows):
            if not row.errors and gone:  # said here: a right that came with the type went with it
                row.errors.append(_issue("reference.not_found", None, id=str(self.kind.id)))
            elif not row.errors:
                self.write(row)
        for row in rows:
            if not row.errors and row.refs:
                self.write_refs(row)

    def write_together(self, rows: Sequence[_Row]) -> bool:
        """Write the rows with a few queries for all of them: the new resources, then the changes, then each one's place
        in the tree, where `write_each` puts it. Whether it did; else something is refused, and nothing of it is left:
        which row and why is `write_each`'s to say. It writes none of a file whose rows must be made in turn, since one
        requires another."""
        if any(self.defs[key].required for row in rows for key in row.refs):
            return False
        before = None if self.tree is None else self.tree.copied()
        try:
            with self.session.write():
                self.make_all(rows)
            return True
        except (SchedulerError, pydantic.ValidationError):
            if before is not None and self.tree is not None:
                self.tree.become(before)
            return False

    def make_all(self, rows: Sequence[_Row]) -> None:
        """Raises the first refusal."""
        resources, tree = self.session.resources, self.tree
        new = [row for row in rows if row.outcome == "create"]
        for row, made in zip(new, resources.create_many([self.new(row) for row in new]), strict=True):
            row.resource_id = made.id
        old = {row.resource_id: self.changes(row) for row in rows if row.outcome == "update" and row.resource_id}
        resources.update_many(old)
        if tree is not None:
            for row in rows:
                if row.resource_id is not None and row.outcome != "unchanged":
                    self.put(tree, row, row.resource_id)
                if row.errors:
                    raise _refusal(row)
            tree.make()
        self.name_all([row for row in rows if row.refs])

    def put(self, tree: "ImportTree", row: _Row, resource_id: uuid.UUID) -> None:
        """Place a row's resource, written already."""
        segments, name = _segments(row.cells.get("path", "")), row.cells.get("name", "")
        if row.outcome == "update" and name:
            tree.names[resource_id] = name  # later rows' paths name it so
        tree.place(resource_id, segments, name, later=True)
        if tree.made > MAX_NEW_GROUPS:
            row.errors.append(_issue("csv.too_many_groups", "path", max=MAX_NEW_GROUPS))

    def name_all(self, rows: Sequence[_Row]) -> None:
        """The second pass (`write_refs`), for all of them together."""
        stored = self.session.resources.get_many(row.resource_id for row in rows if row.resource_id is not None)
        patches: dict[uuid.UUID, ResourcePatch] = {}
        for row in rows:
            if row.resource_id is None:
                continue
            fields = dict(stored[row.resource_id].fields)
            for key, target in row.refs.items():
                fields[key] = str(self.by_key[target].resource_id)
            patches[row.resource_id] = ResourcePatch(fields=fields)
        self.session.resources.update_many(patches)

    def planned(self, raw_rows: Sequence[Sequence[str]]) -> list[_Row]:
        """The rows read, matched, and each one's outcome decided; nothing is written yet."""
        rows = [self.read(number, cells) for number, cells in enumerate(raw_rows, start=1)]
        self.index(rows)
        named = {row.folded for row in rows if row.folded}
        named |= {
            self.fold(value)
            for row in rows
            for key, value in row.values.items()
            if self.defs[key].type == FieldType.RESOURCE and isinstance(value, str)
        }
        self.known = self.existing(sorted(named))
        self.find(rows)
        if self.workspace_id is not None and self.tree is None:
            self.tree = ImportTree(self.session, self.workspace_id)
        for row in rows:
            if not row.errors:
                self.plan(row)
        return rows

    def add_needs(self, rows: Sequence[_Row], needs: _Needs) -> None:
        """Add what writing the planned rows changes to `needs`."""
        for row in rows:
            if row.errors or row.outcome == "unchanged":
                continue
            needs.types.add(self.kind.id)
            if row.resource_id is not None:
                needs.resources.add(row.resource_id)
            if self.sets_unique(row):
                needs.unique.add(self.kind.id)
            if self.tree is not None and not needs.places:
                segments = _segments(row.cells.get("path", ""))
                needs.places = row.resource_id is None or self.tree.moves(row.resource_id, segments)

    def sets_unique(self, row: _Row) -> bool:
        """Whether writing the row checks a unique field's value against the type's other resources: a new value."""
        stored = row.seen.fields if row.seen is not None else {}
        return any(
            definition.unique
            and (key in row.refs or (key in row.values and row.values[key] not in ("", stored.get(key))))
            for key, definition in self.defs.items()
        )

    # reading and matching

    def read(self, number: int, cells: Sequence[str]) -> _Row:
        if len(cells) != len(self.names):
            row = _Row(number, {})
            row.errors.append(_issue("csv.row_length", None, expected=len(self.names), found=len(cells)))
            return row
        row = _Row(number, {name: _unguarded(cell) for name, cell in zip(self.names, cells, strict=True) if name})
        row.key = row.cells.get(self.match_column, "")
        if not row.key:
            row.errors.append(_issue("csv.missing_key", self.match_column))
        else:
            row.folded = self.fold(row.key)
        if "name" in row.cells and not row.cells["name"]:
            row.errors.append(_issue("value.required", "name"))
        for column, text in row.cells.items():
            if not column.startswith("field.") or not text:
                continue
            definition = self.defs[column[6:]]
            try:
                row.values[definition.key] = _value(definition, text)
            except ValueError as error:
                row.errors.append(_issue("value.invalid", column, reason=str(error)))
        if "capacity" in row.cells and row.cells["capacity"] and _number(row.cells["capacity"]) is None:
            row.errors.append(_issue("value.invalid", "capacity", reason="number"))
        if self.workspace_id is not None and len(_segments(row.cells.get("path", ""))) > MAX_PATH:
            row.errors.append(_issue("csv.path_too_deep", "path", max=MAX_PATH))
        return row

    def index(self, rows: Sequence[_Row]) -> None:
        """The file's rows by match key; a key two rows share is an error on both."""
        groups: dict[str, list[_Row]] = {}
        for row in rows:
            if row.folded:
                groups.setdefault(row.folded, []).append(row)
        for folded, group in groups.items():
            if len(group) > 1:
                for row in group:
                    row.errors.append(_issue("csv.duplicate_key", self.match_column, key=row.key))
            else:
                self.by_key[folded] = group[0]

    def existing(self, keys: Sequence[str]) -> dict[str, ResourceOut]:
        """The resources the folded keys name, as the caller sees them: by external id across the tenant, or by the
        unique field among the type's resources. A value the caller can't read names nothing (M10 spec §3.13)."""
        if self.match_def is None:
            return self.session.resources.of_external_ids(keys)
        wanted, found = set(keys), dict[str, ResourceOut]()
        cursor: str | None = None
        while True:
            page = self.session.resources.list(limit=500, cursor=cursor, resource_type_id=self.kind.id)
            for resource in page.items:
                value = resource.fields.get(self.match_def.key)
                if value is not None and (folded := unique_key(self.match_def, value)) in wanted:
                    found[folded] = resource
            if page.next_cursor is None:
                return found
            cursor = page.next_cursor

    def find(self, rows: Sequence[_Row]) -> None:
        """Each row's resource, as the caller sees it. One whose key the caller can't read is as if it weren't there
        (M10 spec §3.13): the create then answers as it would for any value, so the import tells nothing a create
        wouldn't."""
        for row in rows:
            if not row.folded or row.errors or (seen := self.known.get(row.folded)) is None:
                continue
            if seen.resource_type_id != self.kind.id:
                row.errors.append(_issue("csv.other_type", self.match_column, key=row.key))
                continue
            row.seen, row.resource_id = seen, seen.id

    # planning

    def plan(self, row: _Row) -> None:
        """Resolve `resource` cells, and decide the outcome."""
        for key, value in list(row.values.items()):
            if self.defs[key].type != FieldType.RESOURCE or not isinstance(value, str):
                continue
            target = self.by_key.get(self.fold(value))
            if target is not None:
                if target.resource_id is not None:
                    row.values[key] = str(target.resource_id)
                else:
                    row.refs[key] = target.folded
                continue
            known = self.known.get(self.fold(value))
            if known is not None:
                row.values[key] = str(known.id)
        if row.seen is None:
            row.outcome = "create"
            return
        row.outcome = "update" if self.differs(row) else "unchanged"

    def fields_of(self, row: _Row, *, deferred: bool) -> dict[str, Any]:
        """The fields to write: what the caller sees, with the file's columns over it; the references to rows not yet
        made kept as stored (`deferred`) or set."""
        merged: dict[str, Any] = dict(row.seen.fields) if row.seen is not None else {}
        for column in row.cells:
            if not column.startswith("field."):
                continue
            key = column[6:]
            if key in row.refs:
                if deferred:
                    continue
                target = self.by_key[row.refs[key]]
                merged[key] = str(target.resource_id)
            elif key in row.values:
                merged[key] = row.values[key]
            else:
                merged.pop(key, None)
        return merged

    def differs(self, row: _Row) -> bool:
        seen = row.seen
        assert seen is not None
        if row.refs or self.fields_of(row, deferred=False) != seen.fields:
            return True
        if "name" in row.cells and row.cells["name"] != seen.name:
            return True
        capacity = row.cells.get("capacity")
        if capacity and Decimal(capacity.replace(",", ".")) != Decimal(str(seen.capacity)):
            return True
        if "description" in row.cells and (row.cells["description"] or None) != seen.description:
            return True
        external = row.cells.get("external_id")
        if self.match_def is not None and external and external != seen.external_id:
            return True
        if self.tree is not None:
            return self.tree.moves(seen.id, _segments(row.cells.get("path", "")))
        return False

    def ordered(self, rows: Sequence[_Row]) -> Iterator[_Row]:
        """The rows in file order, except that a row to be made with a required reference to another row to be made
        comes after it; a cycle of such references is an error on each row in it. Depth-first with a stack of its
        own, so a chain as long as the file can be is fine."""
        state: dict[int, str] = {}
        result: list[_Row] = []

        def needs(row: _Row) -> list[_Row]:
            return [self.by_key[target] for key, target in row.refs.items() if self.defs[key].required]

        for first in rows:
            if first.number in state:
                continue
            state[first.number] = "open"
            path: list[_Row] = [first]
            stack: list[Iterator[_Row]] = [iter(needs(first))]
            while stack:
                target = next(stack[-1], None)
                if target is None:
                    stack.pop()
                    done = path.pop()
                    state[done.number] = "done"
                    result.append(done)
                    continue
                if state.get(target.number) == "done":
                    continue
                if state.get(target.number) == "open":
                    for member in path[path.index(target) :]:
                        if not any(e.code == "csv.reference_cycle" for e in member.errors):
                            member.errors.append(_issue("csv.reference_cycle", None))
                    continue
                state[target.number] = "open"
                path.append(target)
                stack.append(iter(needs(target)))
        return iter(result)

    # writing

    def write(self, row: _Row) -> None:
        for key, target in list(row.refs.items()):
            if self.defs[key].required:
                made = self.by_key[target]
                if made.resource_id is None or made.errors:
                    row.errors.append(_issue("csv.reference_failed", f"field.{key}"))
                    return
                row.values[key] = str(made.resource_id)
                del row.refs[key]
        segments = _segments(row.cells.get("path", ""))
        tree = self.tree
        if tree is not None and row.outcome != "unchanged" and tree.made + tree.missing(segments) > MAX_NEW_GROUPS:
            row.errors.append(_issue("csv.too_many_groups", "path", max=MAX_NEW_GROUPS))
            return
        try:
            if row.outcome == "create":
                self.create(row)
            elif row.outcome == "update":
                self.update(row)
                if self.tree is not None and row.resource_id is not None and row.cells.get("name"):
                    self.tree.names[row.resource_id] = row.cells["name"]  # later rows' paths name it so
            if self.tree is not None and row.resource_id is not None and row.outcome != "unchanged":
                self.tree.place(row.resource_id, segments, row.cells.get("name", ""))
        except SchedulerError as error:
            row.errors.extend(_issues(error))
        except pydantic.ValidationError as error:
            row.errors.extend(_pydantic_issues(error))

    def create(self, row: _Row) -> None:
        row.resource_id = self.session.resources.create(self.new(row)).id

    def new(self, row: _Row) -> ResourceIn:
        fields = {k: v for k, v in self.fields_of(row, deferred=True).items() if v is not None}
        capacity = row.cells.get("capacity")
        external = row.key if self.match_def is None else (row.cells.get("external_id") or None)
        given: dict[str, Any] = {
            "resource_type_id": self.kind.id,
            "name": row.cells["name"],
            "fields": fields,
            "description": row.cells.get("description") or None,
            "external_id": external,
        }
        if capacity:  # left out: the type's default
            given["capacity"] = Decimal(capacity.replace(",", "."))
        return ResourceIn(**given)

    def update(self, row: _Row) -> None:
        assert row.resource_id is not None
        self.session.resources.update(row.resource_id, self.changes(row))

    def changes(self, row: _Row) -> ResourcePatch:
        seen = row.seen
        assert seen is not None
        changes: dict[str, Any] = {"fields": self.fields_of(row, deferred=True)}
        if "name" in row.cells and row.cells["name"] != seen.name:
            changes["name"] = row.cells["name"]
        if capacity := row.cells.get("capacity"):
            changes["capacity"] = Decimal(capacity.replace(",", "."))
        if "description" in row.cells:
            changes["description"] = row.cells["description"] or None
        if self.match_def is not None and (external := row.cells.get("external_id")):
            changes["external_id"] = external
        return ResourcePatch(**changes)

    def write_refs(self, row: _Row) -> None:
        """The second pass: the references to rows of the file made in the first."""
        if row.resource_id is None:
            return
        for target in row.refs.values():
            made = self.by_key[target]
            if made.resource_id is None or made.errors:
                row.errors.append(_issue("csv.reference_failed", None, key=made.key))
                return
        current = self.session.resources.get(row.resource_id)
        fields = dict(current.fields)
        for key, target in row.refs.items():
            fields[key] = str(self.by_key[target].resource_id)
        try:
            self.session.resources.update(row.resource_id, ResourcePatch(fields=fields))
        except SchedulerError as error:
            row.errors.extend(_issues(error))


def _refusal(row: _Row) -> ValidationFailed:
    return ValidationFailed([Issue(error.code, ("rows", row.number), error.params) for error in row.errors])


def _segments(path: str) -> list[str]:
    """A path's names: the export joins them with " / ", and a name may hold a bare "/"."""
    return [part.strip() for part in path.split(_SEPARATOR)] if path.strip() else []


def _column(path: Sequence[str | int]) -> str | None:
    if len(path) >= 2 and path[0] == "fields":
        return f"field.{path[1]}"
    if path and path[0] in _OWN:
        return str(path[0])
    return None


def _issues(error: SchedulerError) -> list[ImportIssueOut]:
    if isinstance(error, ValidationFailed):
        return [_issue(i.code, _column(i.path), **dict(i.params)) for i in error.issues]
    return [ImportIssueOut(code=error.code, column=None, params=dict(error.params))]


def _pydantic_issues(error: pydantic.ValidationError) -> list[ImportIssueOut]:
    """With the limits Pydantic tells beside the reason, as the other routes answer them: the message says them."""
    return [
        ImportIssueOut(
            code="value.invalid",
            column=_column([str(part) for part in item["loc"]]),
            params={key: value for key, value in item.get("ctx", {}).items() if isinstance(value, (int, float, str))}
            | {"reason": item["type"]},
        )
        for item in error.errors()
    ]


# --- the tree --------------------------------------------------------------------------------------------------------


class ImportTree:
    """A workspace's tree, read once, kept up to date as the import places resources. A path's names are matched
    against the children of each level in tree order: a group by its label, a resource by its name."""

    def __init__(self, session: Session, workspace_id: uuid.UUID) -> None:
        self.session, self.workspace_id = session, workspace_id
        self.made = 0  # groups this import made
        nodes = sorted(session.nodes.list(workspace_id), key=lambda n: n.position)
        self.by_parent: dict[uuid.UUID | None, list[NodeOut]] = {}
        self.by_resource: dict[uuid.UUID, NodeOut] = {}
        for node in nodes:
            self.add(node)
        ids = [n.resource_id for n in nodes if n.resource_id is not None]
        self.names = {id: resource.name for id, resource in session.resources.get_many(ids).items()}
        # What `make` writes: the resources that get a node, each with its parent and its name, in the file's order, and
        # those parents; the nodes that move, each to its new parent, and those parents.
        self.new: list[tuple[uuid.UUID, uuid.UUID | None, str]] = []
        self.growing: set[uuid.UUID | None] = set()
        self.moving: dict[uuid.UUID, uuid.UUID | None] = {}
        self.targets: set[uuid.UUID | None] = set()

    def copied(self) -> "ImportTree":
        """The tree as it is now, for `become`."""
        found = copy(self)
        found.by_parent = {parent: list(nodes) for parent, nodes in self.by_parent.items()}
        found.by_resource, found.names = dict(self.by_resource), dict(self.names)
        found.new, found.growing = list(self.new), set(self.growing)
        found.moving, found.targets = dict(self.moving), set(self.targets)
        return found

    def become(self, other: "ImportTree") -> None:
        """What `other` is: after a part of the import that kept nothing, the tree as it was before it."""
        self.made, self.by_parent, self.by_resource = other.made, other.by_parent, other.by_resource
        self.names, self.new, self.growing = other.names, other.new, other.growing
        self.moving, self.targets = other.moving, other.targets

    def add(self, node: NodeOut) -> None:
        """Keep `node` (new, or moved to the end of its new parent's children) in the indexes."""
        self.by_parent.setdefault(node.parent_id, []).append(node)
        if node.resource_id is not None:
            self.by_resource[node.resource_id] = node

    def children(self, parent: uuid.UUID | None) -> list[NodeOut]:
        return self.by_parent.get(parent, [])

    def name(self, node: NodeOut) -> str:
        return node.label if node.label is not None else self.names.get(node.resource_id or uuid.UUID(int=0), "")

    def find(self, segments: Sequence[str]) -> tuple[uuid.UUID | None, int]:
        """The deepest node the path names, and how many of its names it covers."""
        parent: uuid.UUID | None = None
        for depth, segment in enumerate(segments):
            child = next((n for n in self.children(parent) if self.name(n) == segment), None)
            if child is None:
                return parent, depth
            parent = child.id
        return parent, len(segments)

    def missing(self, segments: Sequence[str]) -> int:
        """How many groups placing under the path would make."""
        return len(segments) - self.find(segments)[1]

    def of(self, resource_id: uuid.UUID) -> NodeOut | None:
        return self.by_resource.get(resource_id)

    def moves(self, resource_id: uuid.UUID, segments: Sequence[str]) -> bool:
        """Whether placing the resource would change the tree: it isn't in it, or the path names another place."""
        node = self.of(resource_id)
        if node is None:
            return True
        if not segments:
            return False
        parent, covered = self.find(segments)
        return covered < len(segments) or node.parent_id != parent

    def place(self, resource_id: uuid.UUID, segments: Sequence[str], name: str, *, later: bool = False) -> None:
        """Put the resource under the path, making the groups it lacks; an empty path places a new resource at the
        root and leaves a placed one where it is. `later`: its node may wait for the next ones' and for `make`, which
        writes them together. Where that would show, in the order of a parent's children or in what a path names, the
        waiting ones are written first."""
        node = self.of(resource_id)
        if node is not None and not segments:
            return
        if self.new and self.missing(segments):
            self.make()  # one of them may be what the path names
        parent, covered = self.find(segments)
        for segment in segments[covered:]:
            if parent in self.growing or parent in self.targets:
                self.make()
            group = self.session.nodes.create(self.workspace_id, NodeIn(parent_id=parent, label=segment))
            self.add(group)
            self.made += 1
            parent = group.id
        if node is None:
            if parent in self.targets:
                self.make()
            self.new.append((resource_id, parent, name))
            self.growing.add(parent)
        elif node.parent_id != parent:
            if parent in self.growing or node.id in self.moving:
                self.make()
            self.moving[node.id] = parent
            self.targets.add(parent)
            self.by_parent[node.parent_id] = [n for n in self.children(node.parent_id) if n.id != node.id]
            self.add(node.model_copy(update={"parent_id": parent}))
        if not later:
            self.make()

    def make(self) -> None:
        """Write the nodes that wait: those that move, then the new ones, so that each new one is told where it stays,
        not at a place it leaves again as others move away before it."""
        new, self.new, self.growing = self.new, [], set()
        moving, self.moving, self.targets = self.moving, {}, set()
        if moving:
            self.session.nodes.move_many(self.workspace_id, moving)
        if new:
            names = {id: name for id, _, name in new}
            nodes = [NodeIn(parent_id=parent, resource_id=id) for id, parent, _ in new]
            for node in self.session.nodes.create_many(self.workspace_id, nodes):
                self.add(node)
                if node.resource_id is not None and names[node.resource_id]:
                    self.names[node.resource_id] = names[node.resource_id]
