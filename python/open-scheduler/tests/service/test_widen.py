"""Plugins widen decisions (M10 spec §3.2)."""

import logging
import uuid
from dataclasses import dataclass

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import Forbidden, ValidationFailed
from open_scheduler.hooks import AuthCheck, User, Write
from open_scheduler.permissions import decide
from open_scheduler.plugins import Permission, hookimpl
from open_scheduler.schemas import (
    NodeIn,
    Principal,
    ResourceIn,
    ResourceOut,
    ResourcePatch,
    ResourceTypeOut,
    ResourceTypePatch,
    RoleAssignmentIn,
    RoleIn,
    WorkspaceIn,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import ResourceType

from ..plugins.notes import NOTES
from .build import problems, resource, resource_type, workspace
from .targeted import Recording

SETUP, MIA = User(id="setup"), User(id="mia")
SECRET = FieldDef(key="badge", label="Badge", type=FieldType.TEXT, private=True)


class Widener:
    """Widens `resource.write` on resources of a type named "Open" for holders of `widener.grant`. It reads type names
    through `read`, and looks at the body when the write changes the type. It widens `node.write` and
    `principals.search` for the same holders, and records each call."""

    OPEN_SCHEDULER_NAME = "widener"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self, answer: object = None, raises: bool = False) -> None:
        self.calls: list[tuple[str, frozenset[str]]] = []
        self.answer, self.raises = answer, raises

    @hookimpl
    def permissions(self) -> list[Permission]:
        return [Permission("widener.grant")]

    @hookimpl
    def widen(self, check: AuthCheck, held: frozenset[str], read: Session) -> object:
        self.calls.append((check.action, held))
        if self.raises:
            raise RuntimeError("widen broke")
        if self.answer is not None:
            return self.answer
        if "widener.grant" not in held:
            return None
        if check.action in ("principals.search", "node.write"):
            return True
        target = check.target
        if check.action != "resource.write" or not isinstance(target, Write):
            return None
        type_ids: list[uuid.UUID] = []
        if isinstance(target.record, ResourceOut):
            type_ids.append(target.record.resource_type_id)
        if isinstance(target.body, ResourceIn):
            type_ids.append(target.body.resource_type_id)
        if "resource_type_id" in target.changes and isinstance(target.body, ResourcePatch):
            assert target.body.resource_type_id is not None
            type_ids.append(target.body.resource_type_id)
        names = set(read.scalars(select(ResourceType.name).where(ResourceType.id.in_(type_ids))))
        return names == {"Open"}


@dataclass
class Lab:
    plugin: Widener
    open: ResourceTypeOut
    closed: ResourceTypeOut
    ws: WorkspaceOut
    o: ResourceOut
    c: ResourceOut


@pytest.fixture
def lab(db: Database) -> Lab:
    """Types Open and Closed, one resource of each, a workspace, and Mia holding `widener.grant` tenant-wide only."""
    plugin = Widener()
    with Scheduler(db, plugins=[plugin], load_entry_points=False).session("acme", SETUP) as s:
        open_, closed = resource_type(s, "Open", field_defs=[SECRET]), resource_type(s, "Closed")
        ws = workspace(s, "Lab")
        role = s.roles.create(RoleIn(name="Granted", permissions=["widener.grant"]))
        s.role_assignments.create(RoleAssignmentIn(role_id=role.id, principal=Principal(kind="user", id="mia")))
        o = resource(s, "O", type_=open_, fields={"badge": "B-1"})
        c = resource(s, "C", type_=closed)
    return Lab(plugin, open_, closed, ws, o, c)


def mia(db: Database, plugin: object, host: Recording | None = None) -> SchedulerSession:
    scheduler = Scheduler(db, host or Recording(), plugins=[plugin], load_entry_points=False)
    return scheduler.session("acme", MIA).__enter__()


def test_a_plugin_permission_widens_a_targeted_write(db: Database, lab: Lab) -> None:
    s = mia(db, lab.plugin)
    made = s.resources.create(ResourceIn(resource_type_id=lab.open.id, name="New"))
    s.resources.update(made.id, ResourcePatch(name="Newer"))
    s.resources.delete(made.id)
    with pytest.raises(Forbidden):
        s.resources.create(ResourceIn(resource_type_id=lab.closed.id, name="No"))
    with pytest.raises(Forbidden):  # moving it out of Open: the body names Closed
        s.resources.update(lab.o.id, ResourcePatch(resource_type_id=lab.closed.id))


def test_a_widened_writer_keeps_private_fields_as_stored(db: Database, lab: Lab) -> None:
    """M10 spec §3.2 with M3 spec §4.3: widening `resource.write` doesn't widen `resource.view_private`."""
    s = mia(db, lab.plugin)
    shown = s.resources.update(lab.o.id, ResourcePatch(name="O2", fields={}))
    assert "badge" not in shown.fields
    with pytest.raises(ValidationFailed) as sent:
        s.resources.update(lab.o.id, ResourcePatch(fields={"badge": "X"}))
    assert [p[:2] for p in problems(sent.value)] == [("field.private", ("fields", "badge"))]
    with pytest.raises(Forbidden):  # publishing the field asks `tenant.admin`, never widened
        s.resource_types.update(lab.open.id, ResourceTypePatch(field_defs=[]))
    with Scheduler(db, load_entry_points=False).session("acme", SETUP) as setup:
        assert setup.resources.get(lab.o.id).fields == {"badge": "B-1"}


def test_held_includes_tenant_wide_assignments(db: Database, lab: Lab) -> None:
    s = mia(db, lab.plugin)
    s.nodes.create(lab.ws.id, NodeIn(label="Group"))
    assert ("node.write", frozenset({"widener.grant"})) in lab.plugin.calls


def test_widen_is_not_asked_when_the_core_allows(db: Database, lab: Lab) -> None:
    """Olga holds the owner preset tenant-wide: `decide()` allows her writes before any plugin is asked."""
    with Scheduler(db, plugins=[lab.plugin], load_entry_points=False).session("acme", SETUP) as setup:
        owner = {str(r.preset): r for r in setup.roles.presets()}["owner"]
        setup.role_assignments.create(RoleAssignmentIn(role_id=owner.id, principal=Principal(kind="user", id="olga")))
    lab.plugin.calls.clear()
    with Scheduler(db, Recording(), plugins=[lab.plugin], load_entry_points=False).session(
        "acme", User(id="olga")
    ) as s:
        resource(s, "X", type_=lab.closed)
    assert [action for action, _ in lab.plugin.calls if action == "resource.write"] == []


def test_widen_is_never_asked_for_other_actions(db: Database, lab: Lab) -> None:
    s = mia(db, lab.plugin)
    with pytest.raises(Forbidden):
        s.roles.create(RoleIn(name="Mine", permissions=["widener.grant"]))
    with pytest.raises(Forbidden):
        s.workspaces.create(WorkspaceIn(name="Mine"))
    asked = {action for action, _ in lab.plugin.calls}
    assert asked <= {
        "resource.write",
        "resource_type.write",
        "calendar.write",
        "file.write",
        "node.write",
        "booking_type.write",
        "quota.write",
        "principals.search",
        "resource.view_private",
    }
    assert "role.write" not in asked and "tenant.admin" not in asked


@pytest.mark.parametrize("answer", [1, "yes", [True]])
def test_only_true_allows(db: Database, lab: Lab, answer: object, caplog: pytest.LogCaptureFixture) -> None:
    s = mia(db, Widener(answer=answer))
    with caplog.at_level(logging.WARNING), pytest.raises(Forbidden):
        s.resources.create(ResourceIn(resource_type_id=lab.open.id, name="N"))
    with pytest.raises(Forbidden):
        s.resources.create(ResourceIn(resource_type_id=lab.open.id, name="N"))
    assert sum("must answer True, False or None" in r.message for r in caplog.records) == 1


def test_a_raising_plugin_refuses(db: Database, lab: Lab, caplog: pytest.LogCaptureFixture) -> None:
    s = mia(db, Widener(raises=True))
    with caplog.at_level(logging.ERROR), pytest.raises(Forbidden):
        s.resources.create(ResourceIn(resource_type_id=lab.open.id, name="N"))
    assert any(r.exc_info for r in caplog.records)


def test_the_host_keeps_the_last_word(db: Database, lab: Lab) -> None:
    host = Recording(lambda c: decide(c) and c.action != "resource.write")
    s = mia(db, lab.plugin, host)
    with pytest.raises(Forbidden):
        s.resources.create(ResourceIn(resource_type_id=lab.open.id, name="N"))


def test_a_host_without_widening_plugins_puts_no_widen_on_checks(db: Database) -> None:
    host = Recording(lambda c: True)
    with Scheduler(db, host, plugins=[NOTES], load_entry_points=False).session("acme", SETUP) as s:
        resource(s, "R")
    assert host.checks and all(c.widen is None for c in host.checks)


def test_a_switched_off_plugin_does_not_widen(db: Database, lab: Lab) -> None:
    scheduler = Scheduler(db, Recording(), plugins=[lab.plugin], disabled_plugins=["widener"], load_entry_points=False)
    with scheduler.session("acme", MIA) as s, pytest.raises(Forbidden):
        s.resources.create(ResourceIn(resource_type_id=lab.open.id, name="N"))
