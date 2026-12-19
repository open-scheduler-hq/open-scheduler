"""Making private data public (M3 spec §4.8): an admin who can't see private data can't publish it. Making a booking
type public, making a field public or removing a private one asks `workspace.view_private` as well as
`workspace.admin`. So does adding a public field under a key that the type's bookings or series still hold values for
(a field removed before), since those values would show again, and linking a row to a user, who would then be involved
in the private bookings on it."""

from collections.abc import Iterator

import pytest

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import Forbidden
from open_scheduler.schemas import BookingTypePatch, ResourcePatch, ResourceTypePatch, RoleIn
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import Database

from .build import at, book, resource
from .privacy_build import AGENDA, PUBLIC_AGENDA, ROOM, SALARY, TEAM, Clinic, Users, decided, hookless, open_clinic
from .series_build import repeat, week
from .test_decide_flows import give

PUBLISH_REFUSED = r"^workspace\.view_private is not allowed"
TOPIC = FieldDef(key="topic", label="Topic", type=FieldType.TEXT)


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    with hookless(db) as session:
        yield session


@pytest.fixture
def as_(db: Database) -> Iterator[Users]:
    with decided(db) as users:
        yield users


@pytest.fixture
def clinic(setup: SchedulerSession) -> Clinic:
    return open_clinic(setup)


def test_making_a_private_type_public_needs_view_private(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    frank, alice = as_("frank"), as_("alice")  # Frank administers the workspace, but may not see private data
    with pytest.raises(Forbidden, match=PUBLISH_REFUSED):
        frank.booking_types.update(clinic.sick.id, BookingTypePatch(privacy="public"))
    assert frank.booking_types.update(clinic.sick.id, BookingTypePatch(private_label="Away")).private_label == "Away"
    assert frank.booking_types.update(clinic.event.id, BookingTypePatch(privacy="private")).privacy == "private"
    assert frank.booking_types.update(clinic.sick.id, BookingTypePatch(privacy="private")).privacy == "private"
    assert alice.booking_types.update(clinic.sick.id, BookingTypePatch(privacy="public")).privacy == "public"


def test_making_a_private_field_public_or_removing_it_needs_view_private(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Removing the meeting's private agenda and then adding a public one would show the stored agendas, so the removal
    asks too."""
    frank, alice = as_("frank"), as_("alice")
    for defs in ([PUBLIC_AGENDA, ROOM], [ROOM]):
        with pytest.raises(Forbidden, match=PUBLISH_REFUSED):
            frank.booking_types.update(clinic.meeting.id, BookingTypePatch(field_defs=defs))
    reordered = frank.booking_types.update(clinic.meeting.id, BookingTypePatch(field_defs=[ROOM, AGENDA, TOPIC]))
    assert [(d.key, d.private) for d in reordered.field_defs] == [("room", False), ("agenda", True), ("topic", False)]
    hidden_room = ROOM.model_copy(update={"private": True})
    assert frank.booking_types.update(clinic.meeting.id, BookingTypePatch(field_defs=[hidden_room, AGENDA]))
    published = alice.booking_types.update(clinic.meeting.id, BookingTypePatch(field_defs=[ROOM, PUBLIC_AGENDA]))
    assert [(d.key, d.private) for d in published.field_defs] == [("room", False), ("agenda", False)]


def test_adding_a_public_field_over_values_a_removed_field_left_needs_view_private(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Alice, who may see private data, removes the meeting's private agenda (the values stay stored, hidden). Frank
    can't add a public agenda back, which would show them; a private one, or a key nothing holds, is fine."""
    book(setup, clinic.meeting, at(9), at(10), clinic.bob, fields={"agenda": "Pay rises"})
    frank, alice = as_("frank"), as_("alice")
    alice.booking_types.update(clinic.meeting.id, BookingTypePatch(field_defs=[ROOM]))
    with pytest.raises(Forbidden, match=PUBLISH_REFUSED):
        frank.booking_types.update(clinic.meeting.id, BookingTypePatch(field_defs=[ROOM, PUBLIC_AGENDA]))
    assert frank.booking_types.update(clinic.meeting.id, BookingTypePatch(field_defs=[ROOM, TOPIC]))
    assert frank.booking_types.update(clinic.meeting.id, BookingTypePatch(field_defs=[ROOM, AGENDA]))


def test_values_a_series_template_still_holds_count_too(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    """The workshop series' one occurrence is gone; its template still holds the agenda."""
    weekly = repeat(
        setup, clinic.workshop, week(1), week(1, 10), clinic.bob, rule="FREQ=WEEKLY;COUNT=1", fields={"agenda": "Cuts"}
    )
    [occurrence] = setup.bookings.list(clinic.ws.id, series_id=weekly.id).items
    setup.bookings.delete(occurrence.id)
    as_("alice").booking_types.update(clinic.workshop.id, BookingTypePatch(field_defs=[ROOM]))
    with pytest.raises(Forbidden, match=PUBLISH_REFUSED):
        as_("frank").booking_types.update(clinic.workshop.id, BookingTypePatch(field_defs=[ROOM, PUBLIC_AGENDA]))


def test_a_resource_types_fields_still_need_only_tenant_admin(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Resource types are tenant-wide: their fields need `tenant.admin`, whose holders may see resources' private
    fields anyway (M3 spec §4.8). Alice owns the tenant; Frank administers a workspace, so `resource_type.write`
    (M10 spec §3.1), `tenant.admin` by default, refuses him first."""
    person = setup.resource_types.list().items[0]
    public_salary = SALARY.model_copy(update={"private": False})
    with pytest.raises(Forbidden, match=r"^resource_type\.write is not allowed"):
        as_("frank").resource_types.update(person.id, ResourceTypePatch(field_defs=[public_salary, TEAM]))
    updated = as_("alice").resource_types.update(person.id, ResourceTypePatch(field_defs=[public_salary, TEAM]))
    assert [(d.key, d.private) for d in updated.field_defs] == [("salary", False), ("team", False)]


def test_linking_a_row_to_a_user_needs_view_private(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    """A row's user is involved in the bookings on it (§2.3), so linking Bob's row to Ivan would
    show Ivan Bob's sick leave and its note. Ivan administers the tenant but may not see private data, and managing
    roles can't raise their rights (§3.3): linking a row to a user, or to another one, asks `workspace.view_private`
    too, tenant-wide. Unlinking shows nothing, and a new row has no bookings."""
    it = setup.roles.create(RoleIn(name="IT", permissions=["tenant.admin", "workspace.view"]))
    give(setup, it, "ivan")
    sick = book(setup, clinic.sick, at(9), at(17), clinic.bob, fields={"note": "flu"})
    spare = resource(setup, "Spare")
    ivan = as_("ivan")
    for row, user in ((clinic.bob, "ivan"), (clinic.bob, "dana"), (spare, "ivan")):
        with pytest.raises(Forbidden, match=PUBLISH_REFUSED):
            ivan.resources.update(row.id, ResourcePatch(user_id=user))
    with pytest.raises(Forbidden, match=r"^booking\.view is not allowed"):
        ivan.bookings.get(sick.id)
    assert ivan.resources.update(clinic.bob.id, ResourcePatch(user_id="bob", name="Robert")).name == "Robert"
    assert ivan.resources.update(clinic.bob.id, ResourcePatch(user_id=None)).user_id is None
    assert resource(ivan, "Ivan's laptop", user_id="ivan").user_id == "ivan"
    assert as_("alice").resources.update(clinic.bob.id, ResourcePatch(user_id="bob")).user_id == "bob"
