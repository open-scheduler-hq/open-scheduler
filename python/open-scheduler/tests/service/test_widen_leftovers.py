"""Values a removed field left behind stay hidden from widened writers (M10 spec §3.2, M3 spec §4.8): a writer who
may not see private fields can't publish them, neither by adding the field back as public nor by moving the resource
to a type that defines it publicly."""

from collections.abc import Iterator
from dataclasses import dataclass

import pytest
from sqlalchemy.orm import Session

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import Forbidden, ValidationFailed
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.plugins import Permission, hookimpl
from open_scheduler.schemas import (
    Principal,
    ResourceIn,
    ResourceOut,
    ResourcePatch,
    ResourceTypeIn,
    ResourceTypeOut,
    ResourceTypePatch,
    RoleAssignmentIn,
    RoleIn,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .targeted import Recording

SETUP, MIA = User(id="setup"), User(id="mia")
SECRET = FieldDef(key="badge", label="Badge", type=FieldType.TEXT, private=True)
PUBLIC = FieldDef(key="badge", label="Badge", type=FieldType.TEXT)
ROOM = FieldDef(key="room", label="Room", type=FieldType.TEXT)


class Wide:
    """Widens the resource and resource-type writes, never `resource.view_private`, for holders of `wide.grant`."""

    OPEN_SCHEDULER_NAME = "wide"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def permissions(self) -> list[Permission]:
        return [Permission("wide.grant")]

    @hookimpl
    def widen(self, check: AuthCheck, held: frozenset[str], read: Session) -> bool | None:
        return ("wide.grant" in held and check.action in ("resource.write", "resource_type.write")) or None


@dataclass
class Left:
    person: ResourceTypeOut  # its private `badge` was removed; its resources still hold values under it
    other: ResourceTypeOut  # defines `badge` publicly
    row: ResourceOut


@pytest.fixture
def left(db: Database) -> Left:
    with Scheduler(db, plugins=[Wide()], load_entry_points=False).session("acme", SETUP) as s:
        person = s.resource_types.create(ResourceTypeIn(name="Person", field_defs=[SECRET, ROOM]))
        other = s.resource_types.create(ResourceTypeIn(name="Other", field_defs=[PUBLIC]))
        row = s.resources.create(ResourceIn(resource_type_id=person.id, name="R", fields={"badge": "B-1"}))
        role = s.roles.create(RoleIn(name="Wide", permissions=["wide.grant"]))
        s.role_assignments.create(RoleAssignmentIn(role_id=role.id, principal=Principal(kind="user", id="mia")))
        person = s.resource_types.update(person.id, ResourceTypePatch(field_defs=[ROOM]))  # the values stay
    return Left(person, other, row)


@pytest.fixture
def mia(db: Database) -> Iterator[SchedulerSession]:
    with Scheduler(db, Recording(), plugins=[Wide()], load_entry_points=False).session("acme", MIA) as session:
        yield session


def stored_badge(db: Database, left: Left) -> object:
    with Scheduler(db, plugins=[Wide()], load_entry_points=False).session("acme", SETUP) as s, s.read() as raw:
        from open_scheduler.storage.models import Resource

        found = raw.get(Resource, left.row.id)
        assert found is not None
        return found.fields.get("badge")


def test_adding_a_removed_field_back_as_public_takes_tenant_admin(left: Left, mia: SchedulerSession) -> None:
    with pytest.raises(Forbidden):
        mia.resource_types.update(left.person.id, ResourceTypePatch(field_defs=[ROOM, PUBLIC]))
    mia.resource_types.update(left.person.id, ResourceTypePatch(field_defs=[ROOM, SECRET]))  # private: allowed
    other = FieldDef(key="floor", label="Floor", type=FieldType.TEXT)
    mia.resource_types.update(left.person.id, ResourceTypePatch(field_defs=[ROOM, SECRET, other]))  # held by none


def test_moving_a_resource_to_a_type_that_shows_a_leftover_is_refused(
    db: Database, left: Left, mia: SchedulerSession
) -> None:
    with pytest.raises(ValidationFailed) as refused:
        mia.resources.update(left.row.id, ResourcePatch(resource_type_id=left.other.id))
    assert [(code, path) for code, path, _ in ((i.code, tuple(i.path), i.params) for i in refused.value.issues)] == [
        ("field.private", ("fields", "badge"))
    ]
    assert stored_badge(db, left) == "B-1"
    assert "badge" not in mia.resources.get(left.row.id).fields
