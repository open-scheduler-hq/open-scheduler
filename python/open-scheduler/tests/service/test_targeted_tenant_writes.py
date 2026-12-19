"""Tenant-wide writes ask targeted actions (M10 spec §3.1), and a writer who may not see private fields neither reads
nor changes them (M3 spec §4.3, M10 spec §3.2)."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path

import pytest

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import Forbidden, ValidationFailed
from open_scheduler.files import LocalFiles
from open_scheduler.hooks import AuthCheck, Upload, User
from open_scheduler.schemas import (
    CalendarPatch,
    Principal,
    ResourceIn,
    ResourceOut,
    ResourcePatch,
    ResourceTypePatch,
    RoleAssignmentIn,
    WorkspaceIn,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.write_targets import changed_keys
from open_scheduler.storage import Database

from ..pictures import png
from .build import calendar, problems, resource, resource_type
from .targeted import Recording, old_actions, targeted

OWNER = User(id="owner")
SECRET = FieldDef(key="badge", label="Badge", type=FieldType.TEXT, private=True)
NOTE = FieldDef(key="note", label="Note", type=FieldType.TEXT)
T = datetime(2026, 12, 1, tzinfo=UTC)


def session(db: Database, host: Recording | None, user: User = OWNER, **kw: object) -> SchedulerSession:
    return Scheduler(db, host, load_entry_points=False, **kw).session("acme", user).__enter__()  # pyright: ignore[reportArgumentType]


@pytest.fixture
def host() -> Recording:
    return Recording(lambda check: True)


def test_resource_writes_ask_their_action_once_with_its_target(db: Database, host: Recording) -> None:
    s = session(db, host)
    kind = resource_type(s, "Device")
    host.checks.clear()
    made = s.resources.create(ResourceIn(resource_type_id=kind.id, name="R"))
    [(action, target)] = targeted(host)
    assert (action, target.op, target.record, target.changes) == (
        "resource.write",
        "create",
        None,
        frozenset({"resource_type_id", "name"}),
    )
    assert isinstance(target.body, ResourceIn) and old_actions(host) == []
    for patch, changes in ((ResourcePatch(name="New"), {"name"}), (ResourcePatch(name="New"), set[str]())):
        host.checks.clear()
        s.resources.update(made.id, patch)
        [(action, target)] = targeted(host)
        assert (action, target.op, target.changes) == ("resource.write", "update", frozenset(changes))
        assert isinstance(target.record, ResourceOut) and target.record.id == made.id
    host.checks.clear()
    s.resources.delete(made.id)
    [(action, target)] = targeted(host)
    assert (action, target.op, target.changes, target.body) == ("resource.write", "delete", frozenset(), None)
    assert old_actions(host) == []


def test_resource_type_writes_ask_their_action_once_with_its_target(db: Database, host: Recording) -> None:
    s = session(db, host)
    host.checks.clear()
    kind = resource_type(s, "Device")
    [(action, target)] = targeted(host)
    assert (action, target.op, target.changes) == (
        "resource_type.write",
        "create",
        frozenset({"name", "default_capacity", "field_defs"}),
    )
    host.checks.clear()
    s.resource_types.update(kind.id, ResourceTypePatch(name="Device", default_capacity=Decimal("1.0")))
    [(action, target)] = targeted(host)
    assert (action, target.op, target.changes) == ("resource_type.write", "update", frozenset())
    host.checks.clear()
    s.resource_types.delete(kind.id)
    assert [(a, t.op) for a, t in targeted(host)] == [("resource_type.write", "delete")]
    assert old_actions(host) == []


def test_calendar_writes_ask_their_action_once_with_its_target(db: Database, host: Recording) -> None:
    s = session(db, host)
    host.checks.clear()
    office = calendar(s)
    s.calendars.update(office.id, CalendarPatch(name="Branch"))
    s.calendars.delete(office.id)
    assert [(a, t.op, t.changes) for a, t in targeted(host)] == [
        ("calendar.write", "create", frozenset({"name", "parent_id", "time_zone"})),
        ("calendar.write", "update", frozenset({"name"})),
        ("calendar.write", "delete", frozenset()),
    ]
    assert old_actions(host) == []


def test_uploads_ask_file_write_before_and_after_the_bytes(db: Database, tmp_path: Path, host: Recording) -> None:
    s = session(db, host, files=LocalFiles(tmp_path))
    host.checks.clear()
    s.files.may_upload()
    s.files.create(png())
    [(a1, before), (a2, after)] = targeted(host)
    assert (a1, before.op, before.body) == ("file.write", "create", None)
    assert a2 == "file.write" and isinstance(after.body, Upload) and after.body.content_type == "image/png"
    assert old_actions(host) == []


@pytest.mark.parametrize(
    ("preset", "scope", "allowed"),
    [("owner", "tenant", True), ("admin", "tenant", False), ("admin", "workspace", False), ("member", "tenant", False)],
)
def test_tenant_writes_allow_whom_they_allowed(db: Database, preset: str, scope: str, allowed: bool) -> None:
    """With `decide()`: only `tenant.admin` tenant-wide (the owner preset), as before."""
    setup = session(db, None, User(id="setup"))
    presets = {str(r.preset): r for r in setup.roles.presets()}
    ws = setup.workspaces.create(WorkspaceIn(name="Lab"))
    setup.role_assignments.create(
        RoleAssignmentIn(
            role_id=presets[preset].id,
            principal=Principal(kind="user", id="mia"),
            workspace_id=None if scope == "tenant" else ws.id,
        )
    )
    kind = resource_type(setup, "Device")
    mia = session(db, Recording(), User(id="mia"))
    attempts: list[Callable[[], object]] = [
        lambda: mia.resources.create(ResourceIn(resource_type_id=kind.id, name="R")),
        lambda: mia.resource_types.update(kind.id, ResourceTypePatch(name="X")),
        lambda: calendar(mia, "Mine"),
    ]
    for attempt in attempts:
        if allowed:
            attempt()
        else:
            with pytest.raises(Forbidden):
                attempt()


def widened(check: AuthCheck) -> bool:
    """A widened writer: every targeted write and every read, never `tenant.admin`, never private sight."""
    return check.action not in ("tenant.admin", "resource.view_private", "workspace.view_private")


def test_private_fields_stay_with_who_may_see_them(db: Database) -> None:
    """M3 spec §4.3 for resources, under M10 spec §3.2's widened `resource.write`."""
    setup = session(db, None, User(id="setup"))
    kind = resource_type(setup, "Badge holder", field_defs=[SECRET, NOTE])
    plain = resource_type(setup, "Plain", field_defs=[NOTE])
    ann = resource(setup, "Ann", type_=kind, fields={"badge": "B-7", "note": "x"})
    host = Recording(widened)
    mia = session(db, host, User(id="mia"))
    # the check's record and changes are as Mia may see them
    shown = mia.resources.update(ann.id, ResourcePatch(fields={"note": "x"}))
    [(_, target)] = targeted(host)
    assert isinstance(target.record, ResourceOut) and "badge" not in target.record.fields
    assert target.changes == frozenset()
    assert "badge" not in shown.fields
    # what she sends is merged onto the private values she can't see
    mia.resources.update(ann.id, ResourcePatch(fields={"note": "y"}))
    assert setup.resources.get(ann.id).fields == {"badge": "B-7", "note": "y"}
    # sending a private field, or moving the resource to a type where it isn't private, is refused
    with pytest.raises(ValidationFailed) as sent:
        mia.resources.update(ann.id, ResourcePatch(fields={"note": "y", "badge": ""}))
    assert problems(sent.value) == [("field.private", ("fields", "badge"), {})]
    with pytest.raises(ValidationFailed) as moved:
        mia.resources.update(ann.id, ResourcePatch(resource_type_id=plain.id))
    assert problems(moved.value) == [("field.private", ("fields", "badge"), {})]
    # creating with a private value she couldn't read back is refused, and nothing is stored
    with pytest.raises(ValidationFailed) as made:
        mia.resources.create(ResourceIn(resource_type_id=kind.id, name="Bo", fields={"badge": "B-8"}))
    assert problems(made.value) == [("field.private", ("fields", "badge"), {})]
    assert [r.name for r in setup.resources.list().items] == ["Ann"]
    assert setup.resources.get(ann.id).fields == {"badge": "B-7", "note": "y"}


def test_making_a_private_field_public_takes_tenant_admin(db: Database) -> None:
    """M10 spec §3.2: publishing private values is never widened (as M3 spec §4.8 for booking types)."""
    setup = session(db, None, User(id="setup"))
    kind = resource_type(setup, "Badge holder", field_defs=[SECRET, NOTE])
    host = Recording(widened)
    mia = session(db, host, User(id="mia"))
    public = SECRET.model_copy(update={"private": False})
    for defs in ([public, NOTE], [NOTE]):  # made public; removed
        host.checks.clear()
        with pytest.raises(Forbidden):
            mia.resource_types.update(kind.id, ResourceTypePatch(field_defs=defs))
        assert "tenant.admin" in [c.action for c in host.checks]
    extra = FieldDef(key="desk", label="Desk", type=FieldType.TEXT)
    mia.resource_types.update(kind.id, ResourceTypePatch(field_defs=[SECRET, NOTE, extra]))  # adding is fine
    assert setup.resource_types.get(kind.id).field_defs[0].private is True
    setup.resource_types.update(kind.id, ResourceTypePatch(field_defs=[public, NOTE, extra]))  # no hooks: allowed


def test_changed_keys_compares_values_not_spellings() -> None:
    """M10 spec §3.1: the keys that change."""
    before = ResourceOut.model_validate(
        {
            "id": uuid.UUID(int=1),
            "resource_type_id": uuid.UUID(int=2),
            "name": "R",
            "capacity": 1,
            "fields": {"n": 1},
            "calendar_id": None,
            "user_id": None,
            "description": None,
            "metadata": {},
            "external_id": None,
            "created_at": T,
            "updated_at": T,
        }
    )
    assert changed_keys({"capacity": Decimal("1.0")}, before) == frozenset()
    assert changed_keys({"name": "R", "metadata": {}}, before) == frozenset()
    assert changed_keys({"fields": {"n": True}}, before) == {"fields"}  # True isn't 1
    assert changed_keys({"name": "S", "capacity": 2}, before) == {"name", "capacity"}
