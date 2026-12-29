"""The resource import (M10 spec §3.13): a file of the export's columns creates and updates one type's resources, as
the caller, all rows or none."""

import time
import uuid
from collections.abc import Callable, Iterator
from typing import Any

import pytest

import open_scheduler.data_out.csv_import as csv_import
from open_scheduler.data_out.csv_import import ImportTree, import_resources
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import ValidationFailed
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.schemas import FieldOption, ResourceImportOut, ResourceIn, ResourceTypeIn, WorkspaceIn
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from ..service.targeted import Recording

CODE = FieldDef(key="code", label="Code", type=FieldType.TEXT)
EMAIL = FieldDef(key="email", label="Email", type=FieldType.TEXT, unique=True)
SECRET = FieldDef(key="secret", label="Secret", type=FieldType.TEXT, unique=True, private=True)
SIZE = FieldDef(key="size", label="Size", type=FieldType.NUMBER)
SINCE = FieldDef(key="since", label="Since", type=FieldType.DATE)
ON = FieldDef(key="on", label="On", type=FieldType.BOOLEAN)
COLOR = FieldDef(
    key="color",
    label="Color",
    type=FieldType.SELECT,
    options=[FieldOption(value="red", label="Red"), FieldOption(value="blue", label="Blue")],
)
LEAD = FieldDef(key="lead", label="Lead", type=FieldType.RESOURCE)
BOSS = FieldDef(key="boss", label="Boss", type=FieldType.RESOURCE, required=True)
OWNER = User(id="owner")


@pytest.fixture(autouse=True)
def _before_the_bookings(before_the_bookings: None) -> None:
    """The process runs from 2026-12-01 (../conftest.py)."""


@pytest.fixture
def s(db: Database) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False).session("acme", OWNER) as session:
        yield session


def kind(s: SchedulerSession, *defs: FieldDef, name: str = "Member") -> uuid.UUID:
    return s.resource_types.create(ResourceTypeIn(name=name, field_defs=list(defs))).id


def run(s: SchedulerSession, type_id: uuid.UUID, csv: str, **kw: Any) -> ResourceImportOut:
    return import_resources(s, csv=csv, resource_type_id=type_id, match=kw.pop("match", "external_id"), **kw)


def outcomes(answer: ResourceImportOut) -> list[str]:
    return [row.outcome for row in answer.rows]


def errors(answer: ResourceImportOut) -> list[list[tuple[str, str | None]]]:
    return [[(e.code, e.column) for e in row.errors] for row in answer.rows]


def by_name(s: SchedulerSession) -> dict[str, Any]:
    return {r.name: r for r in s.resources.list(limit=1000).items}


# --- creating and updating ------------------------------------------------------------------------------------------


def test_a_file_creates_its_rows(s: SchedulerSession) -> None:
    member = kind(s, CODE)
    answer = run(s, member, "external_id,name,field.code\nx1,Ann,A-1\nx2,Ben,B-2\n")
    assert answer.applied and outcomes(answer) == ["create", "create"]
    rows = by_name(s)
    assert (rows["Ann"].external_id, rows["Ann"].fields) == ("x1", {"code": "A-1"})
    assert answer.rows[0].resource_id == rows["Ann"].id


def test_importing_the_same_file_again_changes_nothing(s: SchedulerSession) -> None:
    member = kind(s, CODE, SIZE)
    csv = "external_id;name;capacity;field.code;field.size\nx1;Ann;2;A-1;1,5\n"
    run(s, member, csv)
    assert outcomes(run(s, member, csv)) == ["unchanged"]


def test_a_changed_cell_updates_its_row_only(s: SchedulerSession) -> None:
    member = kind(s, CODE)
    run(s, member, "external_id,name,field.code\nx1,Ann,A-1\nx2,Ben,B-2\n")
    answer = run(s, member, "external_id,name,field.code\nx1,Ann,A-9\nx2,Ben,B-2\n")
    assert outcomes(answer) == ["update", "unchanged"]
    assert by_name(s)["Ann"].fields == {"code": "A-9"}


def test_an_empty_cell_clears_and_an_absent_column_keeps(s: SchedulerSession) -> None:
    member = kind(s, CODE, SIZE)
    run(s, member, "external_id,name,field.code,field.size,description\nx1,Ann,A-1,3,Note\n")
    run(s, member, "external_id,name,field.code,description\nx1,Ann,,\n")
    ann = by_name(s)["Ann"]
    assert (ann.fields, ann.description) == ({"size": 3}, None)


def test_values_read_as_their_types(s: SchedulerSession) -> None:
    member = kind(s, SIZE, SINCE, ON, COLOR)
    csv = (
        "external_id,name,field.size,field.since,field.on,field.color\n"
        'x1,Ann,"2,5",31.12.2026,ja,Blue\n'
        "x2,Ben,4,2027-01-02,false,red\n"
    )
    assert run(s, member, csv).applied
    rows = by_name(s)
    assert rows["Ann"].fields == {"size": 2.5, "since": "2026-12-31", "on": True, "color": "blue"}
    assert rows["Ben"].fields == {"size": 4, "since": "2027-01-02", "on": False, "color": "red"}


def test_a_formula_guard_is_taken_off(s: SchedulerSession) -> None:
    member = kind(s, CODE)
    run(s, member, "external_id,name,field.code\nx1,Ann,'+49 1\n")
    assert by_name(s)["Ann"].fields == {"code": "+49 1"}


def test_a_dry_run_keeps_nothing(s: SchedulerSession) -> None:
    member = kind(s)
    answer = run(s, member, "external_id,name\nx1,Ann\n", dry_run=True)
    assert (answer.applied, outcomes(answer)) == (False, ["create"])
    assert "Ann" not in by_name(s)


def test_one_bad_row_keeps_none(s: SchedulerSession) -> None:
    member = kind(s, SIZE)
    answer = run(s, member, "external_id,name,field.size\nx1,Ann,3\nx2,Ben,abc\n")
    assert (answer.applied, outcomes(answer)) == (False, ["create", "error"])
    assert errors(answer)[1] == [("value.invalid", "field.size")]
    assert by_name(s) == {}


def test_an_export_imports_back_unchanged(s: SchedulerSession) -> None:
    from open_scheduler.data_out.csv_exports import resources_export
    from open_scheduler.data_out.csv_format import cell_text, csv_options
    from open_scheduler.data_out.csv_plugin import export_options

    member = kind(s, CODE, SINCE)
    run(s, member, "external_id,name,field.code,field.since\nx1,Ann,A-1,2026-01-02\nx2,Ben,,\n")
    options = export_options(locale="en", headers="keys", delimiter="comma", decimal=None, guard=None, time_zone=None)
    export = resources_export(s, options, workspace_id=None, max_rows=100)
    plain = csv_options(headers="keys")
    lines = [",".join(export.header)] + [",".join(cell_text(cell, plain) for cell in row) for row in export.rows]
    assert outcomes(run(s, member, "\n".join(lines))) == ["unchanged", "unchanged"]


def test_an_export_of_a_workspace_imports_back_unchanged(s: SchedulerSession) -> None:
    """With `headers=keys`, a workspace's export, paths and all, is a file the import takes as it is."""
    import csv
    import io

    from open_scheduler.data_out.csv_exports import resources_export
    from open_scheduler.data_out.csv_format import cell_text, csv_options
    from open_scheduler.data_out.csv_plugin import export_options

    member = kind(s, CODE)
    ws = s.workspaces.create(WorkspaceIn(name="Team")).id
    csv_in = 'external_id,name,path,field.code\nx1,Ann,R/D / Lab,"A,1"\nx2,Ben,Ops,\nx3,Cid,,C\n'
    assert run(s, member, csv_in, workspace_id=ws).applied
    options = export_options(locale="en", headers="keys", delimiter="comma", decimal=None, guard=None, time_zone=None)
    export = resources_export(s, options, workspace_id=ws, max_rows=100)
    plain = csv_options(headers="keys")
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(export.header)
    writer.writerows([cell_text(cell, plain) for cell in row] for row in export.rows)
    assert outcomes(run(s, member, out.getvalue(), workspace_id=ws)) == ["unchanged"] * 3


# --- matching -------------------------------------------------------------------------------------------------------


def test_rows_match_by_a_unique_field_ignoring_case(s: SchedulerSession) -> None:
    member = kind(s, EMAIL)
    run(s, member, "name,field.email\nAnn,ann@example.org\n", match="email")
    answer = run(s, member, "name,field.email\nAnn Smith,ANN@example.org\n", match="email")
    assert outcomes(answer) == ["update"]
    assert list(by_name(s)) == ["Ann Smith"]


def test_a_match_that_isnt_a_unique_field_is_refused(s: SchedulerSession) -> None:
    member = kind(s, CODE)
    with pytest.raises(ValidationFailed) as refused:
        run(s, member, "name,field.code\nAnn,A\n", match="code")
    assert [(i.code, i.path) for i in refused.value.issues] == [("value.invalid", ("match",))]


def test_a_key_of_another_type_is_an_error_on_its_row(s: SchedulerSession) -> None:
    other = kind(s, name="Other")
    s.resources.create(ResourceIn(resource_type_id=other, name="Elsewhere", external_id="x1"))
    answer = run(s, kind(s), "external_id,name\nx1,Ann\n")
    assert errors(answer) == [[("csv.other_type", "external_id")]]
    assert by_name(s)["Elsewhere"].resource_type_id == other


def test_a_duplicate_key_in_the_file_is_an_error_on_both_rows(s: SchedulerSession) -> None:
    member = kind(s, EMAIL)
    answer = run(s, member, "name,field.email\nAnn,a@x.org\nAnna,A@X.org\n", match="email")
    assert errors(answer) == [[("csv.duplicate_key", "field.email")]] * 2


def test_a_missing_key_is_an_error(s: SchedulerSession) -> None:
    answer = run(s, kind(s), "external_id,name\n,Ann\n")
    assert errors(answer) == [[("csv.missing_key", "external_id")]]


# --- the file -------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("csv", "columns", "expected"),
    [
        ("external_id,name,name\nx,A,B\n", None, [("csv.duplicate_column", ("csv",))]),
        ("external_id,Name,Title\nx,A,B\n", {"Title": "name"}, [("csv.duplicate_column", ("columns", "Title"))]),
        ("external_id,name,colour\nx,A,B\n", None, [("csv.unknown_column", ("csv",))]),
        ("external_id,label\nx,A\n", None, [("csv.unknown_column", ("csv",)), ("csv.missing_column", ("csv",))]),
        ("name\nA\n", None, [("csv.missing_column", ("csv",))]),
    ],
)
def test_columns_that_dont_fit_are_refused(
    s: SchedulerSession, csv: str, columns: dict[str, str] | None, expected: list[tuple[str, tuple[object, ...]]]
) -> None:
    with pytest.raises(ValidationFailed) as refused:
        run(s, kind(s), csv, columns=columns)
    assert [(i.code, i.path) for i in refused.value.issues] == expected


def test_columns_map_the_files_headers_and_the_exports_others_are_left_alone(s: SchedulerSession) -> None:
    member = kind(s, CODE)
    csv = " Number ,Full name,Code,type,unit\nx1,Ann,A-1,Whatever,days\n"
    columns = {"Number": "external_id", "Full name": "name", "Code": "field.code"}
    assert run(s, member, csv, columns=columns).applied
    assert by_name(s)["Ann"].fields == {"code": "A-1"}


def test_a_short_row_is_an_error(s: SchedulerSession) -> None:
    answer = run(s, kind(s, CODE), "external_id,name,field.code\nx1,Ann\n")
    assert errors(answer) == [[("csv.row_length", None)]]


def test_a_malformed_file_and_too_many_rows_are_refused(s: SchedulerSession, monkeypatch: pytest.MonkeyPatch) -> None:
    member = kind(s)
    with pytest.raises(ValidationFailed) as malformed:
        run(s, member, 'external_id,name\n"x1,Ann\n')
    assert malformed.value.issues[0].code == "csv.malformed"
    monkeypatch.setattr(csv_import, "MAX_ROWS", 2)
    with pytest.raises(ValidationFailed) as many:
        run(s, member, "external_id,name\na,A\nb,B\nc,C\n")
    assert many.value.issues[0].code == "csv.too_many_rows"


# --- references ------------------------------------------------------------------------------------------------------


def test_references_resolve_in_either_order(s: SchedulerSession) -> None:
    member = kind(s, EMAIL, LEAD)
    csv = "name,field.email,field.lead\nAnn,ann@x.org,ben@x.org\nBen,ben@x.org,ANN@x.org\n"
    assert run(s, member, csv, match="email").applied
    rows = by_name(s)
    assert (rows["Ann"].fields["lead"], rows["Ben"].fields["lead"]) == (str(rows["Ben"].id), str(rows["Ann"].id))
    assert outcomes(run(s, member, csv, match="email")) == ["unchanged", "unchanged"]


def test_a_required_reference_to_a_later_row_applies(s: SchedulerSession) -> None:
    member = kind(s, EMAIL, BOSS)
    root = s.resources.create(ResourceIn(resource_type_id=kind(s, name="Root"), name="Root"))
    csv = f"name,field.email,field.boss\nAnn,ann@x.org,ben@x.org\nBen,ben@x.org,{root.id}\n"
    assert run(s, member, csv, match="email").applied
    rows = by_name(s)
    assert rows["Ann"].fields["boss"] == str(rows["Ben"].id)


def test_a_cycle_of_required_references_is_an_error(s: SchedulerSession) -> None:
    member = kind(s, EMAIL, BOSS)
    csv = "name,field.email,field.boss\nAnn,ann@x.org,cid@x.org\nCid,cid@x.org,ann@x.org\n"
    assert errors(run(s, member, csv, match="email")) == [[("csv.reference_cycle", None)]] * 2
    csv = "name,field.email,field.boss\nAnn,ann@x.org,ben@x.org\nBen,ben@x.org,ben@x.org\n"
    answer = run(s, member, csv, match="email")
    assert errors(answer) == [[("csv.reference_failed", "field.boss")], [("csv.reference_cycle", None)]]


def test_an_empty_required_reference_is_the_fields_error(s: SchedulerSession) -> None:
    member = kind(s, EMAIL, BOSS)
    answer = run(s, member, "name,field.email,field.boss\nZed,zed@x.org,\n", match="email")
    assert errors(answer) == [[("field.required", "field.boss")]]


def test_a_reference_to_an_existing_resource_by_its_key_or_id(s: SchedulerSession) -> None:
    member = kind(s, LEAD)
    run(s, member, "external_id,name\nx1,Ann\n")
    ann = by_name(s)["Ann"]
    run(s, member, f"external_id,name,field.lead\nx2,Ben,x1\nx3,Cid,{ann.id}\n")
    rows = by_name(s)
    assert rows["Ben"].fields["lead"] == rows["Cid"].fields["lead"] == str(ann.id)


# --- placing ---------------------------------------------------------------------------------------------------------


def test_a_path_places_each_resource_and_makes_groups_once(s: SchedulerSession) -> None:
    member = kind(s)
    ws = s.workspaces.create(WorkspaceIn(name="Team")).id
    csv = "external_id,name,path\nx1,Ann,Engineering / Backend\nx2,Ben,Engineering / Backend\nx3,Cid,\n"
    assert run(s, member, csv, workspace_id=ws).applied
    nodes = s.nodes.list(ws)
    labels = sorted(n.label for n in nodes if n.label)
    assert labels == ["Backend", "Engineering"]
    backend = next(n for n in nodes if n.label == "Backend")
    rows = by_name(s)
    parents = {n.resource_id: n.parent_id for n in nodes if n.resource_id}
    assert (parents[rows["Ann"].id], parents[rows["Ben"].id], parents[rows["Cid"].id]) == (backend.id, backend.id, None)
    assert outcomes(run(s, member, csv, workspace_id=ws)) == ["unchanged"] * 3


def test_a_path_moves_a_placed_resource_and_an_empty_one_keeps_it(s: SchedulerSession) -> None:
    member = kind(s)
    ws = s.workspaces.create(WorkspaceIn(name="Team")).id
    run(s, member, "external_id,name,path\nx1,Ann,Sales\n", workspace_id=ws)
    assert outcomes(run(s, member, "external_id,name,path\nx1,Ann,\n", workspace_id=ws)) == ["unchanged"]
    assert outcomes(run(s, member, "external_id,name,path\nx1,Ann,Support\n", workspace_id=ws)) == ["update"]
    nodes = s.nodes.list(ws)
    support = next(n for n in nodes if n.label == "Support")
    assert next(n for n in nodes if n.resource_id).parent_id == support.id


# --- as the caller ---------------------------------------------------------------------------------------------------


def host_session(db: Database, answer: Callable[[AuthCheck], bool]) -> SchedulerSession:
    host = Recording(answer)
    return Scheduler(db, host, load_entry_points=False).session("acme", OWNER).__enter__()  # pyright: ignore[reportArgumentType]


def test_every_row_is_checked_as_the_caller(db: Database) -> None:
    s = host_session(db, lambda check: check.action != "resource.write" or getattr(check.target, "op", "") != "create")
    member = kind(s)
    answer = run(s, member, "external_id,name\nx1,Ann\nx2,Ben\n")
    assert errors(answer) == [[("forbidden", None)]] * 2


@pytest.mark.parametrize(
    "refused",
    [
        pytest.param({"resource.view_private"}, id="no view_private"),
        pytest.param({"resource.view_private", "resource.write"}, id="no write either"),
    ],
)
def test_a_private_match_field_tells_nothing_the_caller_cant_read(db: Database, refused: set[str]) -> None:
    """Whether a value exists, the answer is the same for a caller who may not see private fields (M10 spec §3.13)."""
    admin = host_session(db, lambda check: True)
    member = kind(admin, SECRET)
    run(admin, member, "name,field.secret\nAnn,S-1\n", match="secret")
    plain = host_session(db, lambda check: check.action not in refused)
    taken = run(plain, member, "name,field.secret\nGuess,S-1\n", match="secret")
    free = run(plain, member, "name,field.secret\nGuess,S-2\n", match="secret")
    assert errors(taken) == errors(free)
    assert (taken.rows[0].resource_id, outcomes(taken)) == (None, ["error"])


def test_it_joins_an_outer_write(s: SchedulerSession) -> None:
    member = kind(s)
    with pytest.raises(RuntimeError), s.write():
        assert run(s, member, "external_id,name\nx1,Ann\n").applied
        assert "Ann" in by_name(s)
        raise RuntimeError("the caller's own write fails")
    assert "Ann" not in by_name(s)


def test_an_import_with_errors_inside_an_outer_write_leaves_the_rest(s: SchedulerSession) -> None:
    member = kind(s, SIZE)
    with s.write():
        answer = run(s, member, "external_id,name,field.size\nx1,Ann,1\nx2,Ben,abc\n")
        s.resources.create(ResourceIn(resource_type_id=member, name="Own"))
    assert not answer.applied
    assert sorted(by_name(s)) == ["Own"]


def test_five_thousand_rows_with_paths_import_in_time(s: SchedulerSession, db: Database) -> None:
    """Each row costs a bounded number of statements, so the run grows with the rows on any database; on SQLite,
    where the work is the import's own, it also ends within two minutes. (Over a slow link to the database the
    statements set the time: about 17 a row.)"""
    from sqlalchemy import event

    member = kind(s, CODE)
    ws = s.workspaces.create(WorkspaceIn(name="Team")).id
    lines = ["external_id,name,path,field.code"]
    lines += [f"x{i},Row {i},Group {i % 20} / Sub {i % 3},C{i}" for i in range(5_000)]
    statements = 0

    def count(*_: Any) -> None:
        nonlocal statements
        statements += 1

    event.listen(db.engine, "before_cursor_execute", count)
    started = time.monotonic()
    try:
        answer = run(s, member, "\n".join(lines), workspace_id=ws)
    finally:
        event.remove(db.engine, "before_cursor_execute", count)
    took = time.monotonic() - started
    assert answer.applied, [r.errors for r in answer.rows if r.errors][:3]
    assert statements < 20 * 5_000, statements
    if db.engine.dialect.name == "sqlite":
        assert took < 120, took


# --- review findings -------------------------------------------------------------------------------------------------


def test_a_group_whose_label_holds_a_slash_is_one_segment(s: SchedulerSession) -> None:
    """The export joins a path's names with " / "; a name may hold a bare "/"."""
    member = kind(s)
    ws = s.workspaces.create(WorkspaceIn(name="Team")).id
    csv = "external_id,name,path\nx1,Ann,R/D / Lab\n"
    assert run(s, member, csv, workspace_id=ws).applied
    assert sorted(n.label for n in s.nodes.list(ws) if n.label) == ["Lab", "R/D"]
    assert outcomes(run(s, member, csv, workspace_id=ws)) == ["unchanged"]


DAY = FieldDef(key="day", label="Day", type=FieldType.DATE, unique=True)
TONE = FieldDef(
    key="tone",
    label="Tone",
    type=FieldType.SELECT,
    unique=True,
    options=[FieldOption(value="red", label="Red"), FieldOption(value="blue", label="Blue")],
)


@pytest.mark.parametrize(("definition", "cell"), [(DAY, "01.02.2026"), (TONE, "Red")])
def test_a_match_key_compares_as_its_value(s: SchedulerSession, definition: FieldDef, cell: str) -> None:
    member = kind(s, definition)
    csv = f"name,field.{definition.key}\nAnn,{cell}\n"
    assert run(s, member, csv, match=definition.key).applied
    assert outcomes(run(s, member, csv, match=definition.key)) == ["unchanged"]


def test_a_long_chain_of_required_references_imports(s: SchedulerSession) -> None:
    member = kind(s, EMAIL, BOSS)
    root = s.resources.create(ResourceIn(resource_type_id=kind(s, name="Root"), name="Root"))
    count = 2_000  # deeper than Python's recursion limit
    lines = ["name,field.email,field.boss"]
    lines += [f"R{i},r{i}@x.org,r{i + 1}@x.org" for i in range(count - 1)]
    lines.append(f"R{count - 1},r{count - 1}@x.org,{root.id}")
    answer = run(s, member, "\n".join(lines), match="email", dry_run=True)
    assert [r.errors for r in answer.rows if r.errors] == []
    assert outcomes(answer) == ["create"] * count


def test_a_path_may_name_a_resource_the_same_file_renames(s: SchedulerSession) -> None:
    member = kind(s)
    ws = s.workspaces.create(WorkspaceIn(name="Team")).id
    run(s, member, "external_id,name,path\nx1,Ann,\n", workspace_id=ws)
    assert run(s, member, "external_id,name,path\nx1,Anna,\nx2,Ben,Anna\n", workspace_id=ws).applied
    nodes = s.nodes.list(ws)
    assert [n.label for n in nodes if n.label] == []
    anna = by_name(s)["Anna"]
    parents = {n.resource_id: n.parent_id for n in nodes if n.resource_id}
    under = next(n.id for n in nodes if n.resource_id == anna.id)
    assert parents[by_name(s)["Ben"].id] == under


# --- limits on the tree's work ---------------------------------------------------------------------------------------


def test_a_path_is_at_most_10_names_deep(s: SchedulerSession) -> None:
    """Each name of a path may make a group, while the import holds the write: a longer path is its row's error, read
    before anything is written, however long it is."""
    member = kind(s)
    ws = s.workspaces.create(WorkspaceIn(name="Team")).id
    ten = " / ".join(f"g{n}" for n in range(10))
    for deep in (" / ".join(f"g{n}" for n in range(11)), " / ".join("g" for _ in range(5_000))):
        answer = run(s, member, f"external_id,name,path\nx1,Ann,{deep}\nx2,Ben,{ten}\n", workspace_id=ws, dry_run=True)
        assert errors(answer) == [[("csv.path_too_deep", "path")], []]
        assert answer.rows[0].errors[0].params == {"max": 10}
    assert s.nodes.list(ws) == []
    assert run(s, member, f"external_id,name,path\nx2,Ben,{ten}\n", workspace_id=ws).applied


def test_an_import_makes_at_most_500_groups(s: SchedulerSession, monkeypatch: pytest.MonkeyPatch) -> None:
    """A row whose path would make one group more than the import may is its row's error; rows whose groups exist, or
    that the import made already, go on."""
    assert csv_import.MAX_NEW_GROUPS == 500
    monkeypatch.setattr(csv_import, "MAX_NEW_GROUPS", 3)
    member = kind(s)
    ws = s.workspaces.create(WorkspaceIn(name="Team")).id
    csv = "external_id,name,path\nx1,Ann,A / B\nx2,Ben,A / C\nx3,Cid,D\nx4,Dan,A / B\n"
    answer = run(s, member, csv, workspace_id=ws)
    assert errors(answer) == [[], [], [("csv.too_many_groups", "path")], []]
    assert answer.rows[2].errors[0].params == {"max": 3}
    assert s.nodes.list(ws) == []  # one row's error keeps none
    assert run(s, member, csv.replace("x3,Cid,D\n", "x3,Cid,A\n"), workspace_id=ws).applied


def test_imports_of_one_write_may_share_the_tree(s: SchedulerSession, monkeypatch: pytest.MonkeyPatch) -> None:
    """Several types' files into one workspace (a plugin's import) read its tree once, find the groups the earlier ones
    made, and share the number of groups one import may make."""
    monkeypatch.setattr(csv_import, "MAX_NEW_GROUPS", 2)
    person, device = kind(s), kind(s, name="Device")
    ws = s.workspaces.create(WorkspaceIn(name="Team")).id
    reads = 0
    listed = s.nodes.list

    def counted(*args: Any, **kw: Any) -> Any:
        nonlocal reads
        reads += 1
        return listed(*args, **kw)

    with s.write():
        monkeypatch.setattr(s.nodes, "list", counted)
        tree = ImportTree(s, ws)
        assert run(s, person, "external_id,name,path\nx1,Ann,A / B\n", workspace_id=ws, tree=tree).applied
        assert run(s, device, "external_id,name,path\ny1,Laptop,A / B\n", workspace_id=ws, tree=tree).applied
        refused = run(s, device, "external_id,name,path\ny2,Phone,C\n", workspace_id=ws, tree=tree)
        assert reads == 1
    assert errors(refused) == [[("csv.too_many_groups", "path")]]
    nodes = listed(ws)
    assert sorted(n.label for n in nodes if n.label) == ["A", "B"]
    rows = by_name(s)
    parents = {n.resource_id: n.parent_id for n in nodes if n.resource_id}
    assert parents[rows["Ann"].id] == parents[rows["Laptop"].id] is not None
