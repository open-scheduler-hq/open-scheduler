"""Resource types and resources: capacity defaults, custom fields, deletion rules (spec §2.2, §2.3)."""

import uuid
from collections.abc import Callable
from decimal import Decimal

import pytest

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import InUse, NotFound, ValidationFailed
from open_scheduler.ids import uuid7
from open_scheduler.schemas import ResourceIn, ResourcePatch, ResourceTypeIn, ResourceTypePatch
from open_scheduler.service import Scheduler, SchedulerSession

from .build import at, book, booking_type, calendar, issue_codes, place, resource, resource_type, workspace
from .conftest import ALICE

SERIAL = FieldDef(key="serial", label="Serial number", type=FieldType.TEXT)
SERIAL_REQUIRED = FieldDef(key="serial", label="Serial number", type=FieldType.TEXT, required=True)
ROOM = FieldDef(key="room", label="Room", type=FieldType.TEXT)


def test_resource_type_crud(s: SchedulerSession) -> None:
    created = s.resource_types.create(
        ResourceTypeIn(name="Person", capacity_unit="%", default_capacity=Decimal(100), field_defs=[SERIAL])
    )
    assert s.resource_types.get(created.id) == created
    updated = s.resource_types.update(created.id, ResourceTypePatch(capacity_unit="h/day", default_capacity=Decimal(8)))
    assert (updated.name, updated.capacity_unit, updated.default_capacity) == ("Person", "h/day", Decimal(8))
    assert updated.field_defs == [SERIAL]
    assert [t.id for t in s.resource_types.list().items] == [created.id]
    s.resource_types.delete(created.id)
    with pytest.raises(NotFound):
        s.resource_types.get(created.id)


def test_field_defs_are_checked(s: SchedulerSession) -> None:
    with pytest.raises(ValidationFailed) as error:
        s.resource_types.create(ResourceTypeIn(name="Device", field_defs=[SERIAL, SERIAL]))
    assert issue_codes(error.value) == [("value.invalid", ("field_defs", 1, "key"))]
    type_ = resource_type(s)
    with pytest.raises(ValidationFailed):
        s.resource_types.update(type_.id, ResourceTypePatch(field_defs=[SERIAL, SERIAL]))


def test_resource_capacity_defaults_to_the_type(s: SchedulerSession) -> None:
    person = resource_type(s, "Person", capacity=8)
    alice = s.resources.create(ResourceIn(resource_type_id=person.id, name="Alice"))
    bob = s.resources.create(ResourceIn(resource_type_id=person.id, name="Bob", capacity=Decimal("4.5")))
    assert (alice.capacity, bob.capacity) == (Decimal(8), Decimal("4.5"))
    s.resource_types.update(person.id, ResourceTypePatch(default_capacity=Decimal(6)))
    assert s.resources.get(alice.id).capacity == Decimal(8)  # copied on create, not linked


def test_resource_crud(s: SchedulerSession) -> None:
    type_ = resource_type(s, field_defs=[SERIAL])
    scope = resource(s, "Microscope", type_=type_, fields={"serial": "SN-1"}, external_id="inv-7")
    assert s.resources.get(scope.id) == scope
    updated = s.resources.update(scope.id, ResourcePatch(name="Microscope 2", capacity=Decimal(2)))
    assert (updated.name, updated.capacity, updated.fields) == ("Microscope 2", Decimal(2), {"serial": "SN-1"})
    s.resources.delete(scope.id)
    with pytest.raises(NotFound):
        s.resources.get(scope.id)


def test_unknown_resource_type_is_a_reference_error(s: SchedulerSession) -> None:
    with pytest.raises(ValidationFailed) as error:
        s.resources.create(ResourceIn(resource_type_id=uuid7(), name="x"))
    assert issue_codes(error.value) == [("reference.not_found", ("resource_type_id",))]


def test_fields_are_checked_on_create(s: SchedulerSession) -> None:
    type_ = resource_type(s, field_defs=[SERIAL_REQUIRED])
    with pytest.raises(ValidationFailed) as error:
        resource(s, "Microscope", type_=type_, fields={"colour": "red"})
    assert sorted(issue_codes(error.value)) == [
        ("field.required", ("fields", "serial")),
        ("field.unknown", ("fields", "colour")),
    ]


def test_fields_are_checked_on_update_only_when_sent(s: SchedulerSession) -> None:
    type_ = resource_type(s, field_defs=[SERIAL])
    scope = resource(s, "Microscope", type_=type_)
    s.resource_types.update(type_.id, ResourceTypePatch(field_defs=[SERIAL_REQUIRED]))
    assert s.resources.update(scope.id, ResourcePatch(name="Renamed")).name == "Renamed"
    with pytest.raises(ValidationFailed) as error:
        s.resources.update(scope.id, ResourcePatch(fields={}))
    assert issue_codes(error.value) == [("field.required", ("fields", "serial"))]


def test_undefined_keys_are_hidden_and_dropped_on_the_next_write(s: SchedulerSession) -> None:
    type_ = resource_type(s, field_defs=[SERIAL, ROOM])
    scope = resource(s, "Microscope", type_=type_, fields={"serial": "SN-1", "room": "B12"})
    s.resource_types.update(type_.id, ResourceTypePatch(field_defs=[ROOM]))
    assert s.resources.get(scope.id).fields == {"room": "B12"}
    s.resource_types.update(type_.id, ResourceTypePatch(field_defs=[SERIAL, ROOM]))
    assert s.resources.get(scope.id).fields == {"serial": "SN-1", "room": "B12"}  # not rewritten yet


def test_changing_the_resource_type_checks_and_drops_fields(s: SchedulerSession) -> None:
    device = resource_type(s, field_defs=[SERIAL, ROOM])
    room_type = resource_type(s, "Room", field_defs=[ROOM])
    scope = resource(s, "Microscope", type_=device, fields={"serial": "SN-1", "room": "B12"})
    moved = s.resources.update(scope.id, ResourcePatch(resource_type_id=room_type.id))
    assert (moved.resource_type_id, moved.fields) == (room_type.id, {"room": "B12"})
    strict = resource_type(s, "Strict", field_defs=[SERIAL_REQUIRED])
    with pytest.raises(ValidationFailed) as error:
        s.resources.update(scope.id, ResourcePatch(resource_type_id=strict.id))
    assert issue_codes(error.value) == [("field.required", ("fields", "serial"))]


def test_resource_list_filters(s: SchedulerSession) -> None:
    device = resource_type(s)
    person = resource_type(s, "Person")
    scope = resource(s, "Microscope 100%", type_=device, external_id="inv-1")
    resource(s, "Laser", type_=device)
    alice = resource(s, "Alice", type_=person)
    assert [r.id for r in s.resources.list(q="microSCOPE").items] == [scope.id]
    assert [r.id for r in s.resources.list(q="100%").items] == [scope.id]
    assert s.resources.list(q="_").items == []
    assert [r.id for r in s.resources.list(resource_type_id=person.id).items] == [alice.id]
    assert [r.id for r in s.resources.list(external_id="inv-1").items] == [scope.id]


def test_the_resource_search_finds_names_in_any_case_beyond_ascii(s: SchedulerSession) -> None:
    """SQLite's own LIKE folds A to Z only: "übung" must find "Übungsraum" on both databases (the whole-project review,
    I6)."""
    room = resource(s, "Übungsraum")
    doctors = resource(s, "Ärztezimmer", type_=resource_type(s, "Room"))
    for query in ("übung", "ÜBUNG", "Übung"):
        assert [r.id for r in s.resources.list(q=query).items] == [room.id], query
    assert [r.id for r in s.resources.list(q="ärzte").items] == [doctors.id]
    assert [r.id for r in s.resources.list(q="ÄRZTE_").items] == []  # `_` stays a character, not a wildcard


def test_resource_type_in_use(s: SchedulerSession) -> None:
    type_ = resource_type(s)
    resource(s, "Microscope", type_=type_)
    with pytest.raises(InUse) as error:
        s.resource_types.delete(type_.id)
    assert error.value.code == "resource_type.in_use"


def test_resource_in_use(s: SchedulerSession) -> None:
    ws = workspace(s)
    scope = resource(s, "Microscope")
    place(s, ws, scope)
    type_ = booking_type(s, ws)
    booking = book(s, type_, at(9), at(10), scope)
    with pytest.raises(InUse) as error:
        s.resources.delete(scope.id)
    assert error.value.code == "resource.in_use"
    s.bookings.delete(booking.id)
    s.resources.delete(scope.id)


def test_deleting_a_resource_moves_its_children_up(s: SchedulerSession) -> None:
    ws = workspace(s)
    other = workspace(s, "Other")
    site = place(s, ws, "Site")
    lab = resource(s, "Lab")
    lab_node = place(s, ws, lab, parent=site)
    after = place(s, ws, "After", parent=site)
    instruments = [place(s, ws, resource(s, f"Instrument {i}"), parent=lab_node) for i in range(2)]
    elsewhere = place(s, other, lab)
    s.resources.delete(lab.id)
    nodes = {n.id: n for n in s.nodes.list(ws.id)}
    assert lab_node.id not in nodes
    assert [(nodes[n.id].parent_id, nodes[n.id].position) for n in instruments] == [(site.id, 0), (site.id, 1)]
    assert (nodes[after.id].parent_id, nodes[after.id].position) == (site.id, 2)
    assert elsewhere.id not in {n.id for n in s.nodes.list(other.id)}


def test_resources_and_their_types_name_a_calendar_of_the_tenant(s: SchedulerSession, scheduler: Scheduler) -> None:
    office = calendar(s)
    with scheduler.session("other", ALICE) as other:
        foreign = calendar(other)
    person = s.resource_types.create(ResourceTypeIn(name="Person", calendar_id=office.id))
    assert s.resource_types.get(person.id).calendar_id == office.id
    alice = s.resources.create(ResourceIn(resource_type_id=person.id, name="Alice"))
    assert alice.calendar_id is None  # none of its own: it uses its type's
    bob = s.resources.create(ResourceIn(resource_type_id=person.id, name="Bob", calendar_id=office.id))
    assert s.resources.get(bob.id).calendar_id == office.id
    assert s.resources.update(bob.id, ResourcePatch(name="Robert")).calendar_id == office.id
    assert s.resources.update(bob.id, ResourcePatch(calendar_id=None)).calendar_id is None
    assert s.resource_types.update(person.id, ResourceTypePatch(calendar_id=None)).calendar_id is None
    attempts: list[Callable[[uuid.UUID], object]] = [
        lambda missing: s.resource_types.create(ResourceTypeIn(name="x", calendar_id=missing)),
        lambda missing: s.resource_types.update(person.id, ResourceTypePatch(calendar_id=missing)),
        lambda missing: s.resources.create(ResourceIn(resource_type_id=person.id, name="x", calendar_id=missing)),
        lambda missing: s.resources.update(bob.id, ResourcePatch(calendar_id=missing)),
    ]
    for missing in (foreign.id, uuid7()):
        for attempt in attempts:
            with pytest.raises(ValidationFailed) as error:
                attempt(missing)
            assert issue_codes(error.value) == [("reference.not_found", ("calendar_id",))]
