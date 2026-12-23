"""What a deletion's notice says was deleted: the type and the dates, kept for each recipient when it's made, since the
booking or series is gone when they read it. They could see it when it was deleted; of a private type the notice holds
its private label only, and nothing of the rest (description, fields, comment) is ever kept. An earlier notice about it
says the same, and its kind's own values, to those who could see it as it was deleted (M7 spec §2.5, amended
2026-12-22); a deleted resource's name goes from them all."""

import itertools
import json
import uuid
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.permissions import decide
from open_scheduler.plugins import NoticeContext, NoticeDraft, NoticeKind, hookimpl
from open_scheduler.schemas import (
    BookingIn,
    BookingPatch,
    BookingTypeOut,
    BookingTypePatch,
    NoticeItem,
    Principal,
    RoleAssignmentIn,
    RoleIn,
    SeriesIn,
    WorkspacePatch,
)
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database
from open_scheduler.storage.models import NoticeRecipient

from . import notice_build as nb
from .build import alloc, at, booking_type
from .notice_build import Host, Office, Pings, as_user, book, give

NOW = datetime(2026, 12, 7, tzinfo=UTC)
MARKERS = ("M-desc", "M-field", "M-comment")
WHEN = "When: Monday, December 14, 2026, 09:00 – Monday, December 14, 2026, 10:00"


@pytest.fixture
def office(db: Database) -> Office:
    return nb.make_office(db)


def scheduler(db: Database, *plugins: object, hooks: Host | None = None) -> Scheduler:
    return Scheduler(
        db, hooks if hooks is not None else Host(), plugins=list(plugins), load_entry_points=False, clock=lambda: NOW
    )


def inbox(host: Scheduler, user: str, locale: str = "en") -> list[NoticeItem]:
    with as_user(host, user) as s:
        return s.notices.list(locale=locale).items


def told(host: Scheduler, user: str, kind: str = "booking.deleted", locale: str = "en") -> NoticeItem:
    [item] = [item for item in inbox(host, user, locale) if item.kind == kind]
    return item


def rows(db: Database) -> dict[str, object]:
    """What each recipient's row keeps of what was deleted."""
    with db.session(nb.TENANT) as s:
        return {row.user_id: row.deleted for row in s.scalars(select(NoticeRecipient)) if row.deleted is not None}


def delete_one(host: Scheduler, office: Office, type_: BookingTypeOut, description: str = "") -> uuid.UUID:
    """Bob's booking of `type_`, deleted by Alice; the notices are made."""
    with as_user(host, "bob") as bob:
        made = book(bob, type_, office.bob, booked_for="bob", description=description)
    with as_user(host, "alice") as alice:
        alice.bookings.delete(made.id)
    nb.make_notices(host)
    return made.id


def test_a_deletion_says_what_and_when_in_the_inbox_and_to_every_channel(db: Database, office: Office) -> None:
    pings = Pings()
    host = scheduler(db, pings)
    delete_one(host, office, office.meeting, description="M-desc")
    item = told(host, "bob")
    assert item.title == "A booking was deleted"
    assert item.lines == [WHEN, "What: Meeting", "By: Alice", "Where: Team"]
    assert (item.level, item.subject, item.comment) == ("ids", None, None)  # it's gone: nothing to open
    assert told(host, "bob", locale="de").lines[:2] == [
        "Wann: Montag, 14. Dezember 2026, 09:00 – Montag, 14. Dezember 2026, 10:00",
        "Was: Meeting",
    ]
    nb.deliver(host)  # a channel (email) says the same
    [delivery] = [d for d in pings.delivered if d.kind == "booking.deleted"]
    assert list(delivery.texts("en", "UTC").lines) == item.lines
    assert (delivery.level, delivery.subject) == ("ids", None)


def test_a_deleted_series_says_its_first_date(db: Database, office: Office) -> None:
    host = scheduler(db)
    with as_user(host, "dana") as dana:
        series = dana.series.create(
            SeriesIn(
                booking_type_id=office.meeting.id,
                start=at(9),
                end=at(10),
                rule="FREQ=WEEKLY;COUNT=3",
                time_zone="UTC",
                resources=[alloc(office.bob)],
            )
        )
        dana.series.delete(series.id)
    nb.make_notices(host)
    item = told(host, "bob", "series.deleted")
    assert item.title == "A repeating booking was deleted"
    assert item.lines == [WHEN, "What: Meeting", "By: Dana", "Where: Team"]


def test_a_whole_day_booking_is_told_as_its_days_in_the_workspaces_zone(db: Database, office: Office) -> None:
    host = scheduler(db)
    with as_user(host, "alice") as alice:
        alice.workspaces.update(office.ws.id, WorkspacePatch(time_zone="Europe/Berlin"))
        days = booking_type(alice, office.ws, "Vacation", granularity="day")
        start, end = datetime(2026, 12, 22, 23, tzinfo=UTC), datetime(2027, 1, 2, 23, tzinfo=UTC)
        made = alice.bookings.create(
            BookingIn(booking_type_id=days.id, start=start, end=end, resources=[alloc(office.bob)])
        )
        alice.bookings.delete(made.id)
    nb.make_notices(host)
    assert told(host, "bob").lines[:2] == [
        "When: Wednesday, December 23, 2026 – Saturday, January 2, 2027",
        "What: Vacation",
    ]


@pytest.mark.parametrize("label", ["Away", ""])
def test_a_private_type_is_told_by_its_label_only(db: Database, office: Office, label: str) -> None:
    host = scheduler(db)
    with as_user(host, "alice") as alice:
        alice.booking_types.update(office.sick.id, BookingTypePatch(private_label=label))
    delete_one(host, office, office.sick, description="M-desc")
    item = told(host, "bob")
    assert item.lines == [WHEN, *([f"What: {label}"] if label else []), "By: Alice", "Where: Team"]
    assert "Sick" not in json.dumps(rows(db)) + item.model_dump_json()


def test_a_type_made_private_later_hides_its_name_again(db: Database, office: Office) -> None:
    host = scheduler(db)
    delete_one(host, office, office.meeting)
    with as_user(host, "alice") as alice:
        alice.booking_types.update(office.meeting.id, BookingTypePatch(privacy="private", private_label="Busy then"))
    assert told(host, "bob").lines[:2] == [WHEN, "What: Busy then"]


def test_who_may_no_longer_view_the_workspace_reads_only_that_a_booking_was_deleted(
    db: Database, office: Office
) -> None:
    class Closed(Host):
        closed = False

        def authorize(self, check: AuthCheck) -> bool:
            return not (self.closed and check.user.id == "bob") and decide(check)

    hooks = Closed()
    host = scheduler(db, hooks=hooks)
    delete_one(host, office, office.meeting)
    assert told(host, "bob").lines[:2] == [WHEN, "What: Meeting"]
    hooks.closed = True
    assert (told(host, "bob").title, told(host, "bob").lines) == ("A booking was deleted", [])


def test_a_notice_from_before_its_booking_was_deleted_still_says_what_it_said(db: Database, office: Office) -> None:
    """A notice about a booking, read after the booking is deleted by who could see it then, says no more and no less
    than it did: its type, times and the kind's own values."""
    pings = Pings()
    host = scheduler(db, pings)
    with as_user(host, "dana") as dana:
        made = book(dana, office.meeting, office.bob)
    nb.make_notices(host)
    before = told(host, "bob", "pings.booked").lines
    with as_user(host, "dana") as dana:
        dana.bookings.delete(made.id)
    nb.make_notices(host)
    assert told(host, "bob", "booking.booked_for_you").lines == [WHEN, "What: Meeting", "By: Dana", "Where: Team"]
    assert told(host, "bob", "pings.booked").lines == before == ["Extra: x", "What: Meeting"]
    assert told(host, "bob").lines[:2] == [WHEN, "What: Meeting"]


def assigned(role_id: uuid.UUID, user: str, office: Office) -> RoleAssignmentIn:
    return RoleAssignmentIn(role_id=role_id, principal=Principal(kind="user", id=user), workspace_id=office.ws.id)


@pytest.mark.parametrize("change", ["type made private", "role taken"])
def test_an_earlier_notice_tells_of_a_deleted_booking_only_who_could_see_it_as_deleted(
    db: Database, office: Office, change: str
) -> None:
    """Eve (who may see private bookings) could see the booking as it was deleted: Pings' earlier notice still says what
    it said. Gina could no longer see it (the type was made private, or the role that let her see private ones was
    taken; she still views the workspace): she reads no more of it after the deletion than before: no type, values."""
    pings = Pings(("gina", "eve"))
    host = scheduler(db, pings)
    with as_user(host, "alice") as alice:
        role = alice.roles.create(RoleIn(name="Nurse", permissions=["workspace.view", "booking.view_private"]))
        viewer = alice.roles.create(RoleIn(name="Looker", permissions=["workspace.view"]))
        given = alice.role_assignments.create(
            assigned(role.id if change == "role taken" else viewer.id, "gina", office)
        )
        alice.role_assignments.create(assigned(role.id, "eve", office))
    with as_user(host, "bob") as bob:
        made = book(bob, office.sick if change == "role taken" else office.meeting, office.bob, booked_for="bob")
    nb.make_notices(host)
    assert told(host, "gina", "pings.booked").lines[0] == "Extra: x"
    with as_user(host, "alice") as alice:
        if change == "type made private":
            alice.booking_types.update(office.meeting.id, BookingTypePatch(privacy="private", private_label="Busy"))
        else:
            alice.role_assignments.delete(given.id)
            alice.role_assignments.create(assigned(viewer.id, "gina", office))
    before = told(host, "gina", "pings.booked").lines
    with as_user(host, "alice") as alice:
        alice.bookings.delete(made.id)
    nb.make_notices(host)
    assert told(host, "gina", "pings.booked").lines == before == []
    assert told(host, "eve", "pings.booked").lines[0] == "Extra: x"


@dataclass
class Names:
    """A plugin whose kind `names.booked` names the booking's resources for its people, as a product's notices do."""

    OPEN_SCHEDULER_NAME = "names"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def _make(self, context: NoticeContext) -> Sequence[NoticeDraft]:
        event = context.event
        ids = {uuid.UUID(str(item["resource_id"])) for item in event.data["resources"]}
        names = ", ".join(sorted(found.name for found in context.session.resources.get_many(ids).values()))
        return [NoticeDraft("booking", event.subject_id, ("people",), values={"resource": names})]

    @hookimpl
    def notice_kinds(self) -> list[NoticeKind]:
        return [NoticeKind("names.booked", ("booking.created",), self._make, values=("resource",))]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {"en": {"names.booked.title": "{resource} is booked", "names.booked.missing.resource": "something"}}


def test_a_deleted_resources_name_goes_from_the_notices_that_named_it(db: Database, office: Office) -> None:
    """Whether its booking was deleted first (a resource with bookings can't be) or moved off it, a notice that named
    a resource since deleted says the kind's word for it instead."""
    host = scheduler(db, Names())
    with as_user(host, "dana") as dana:
        gone = book(dana, office.meeting, office.rooms[0], booked_for="bob")
        moved = book(dana, office.meeting, office.rooms[1], booked_for="bob", day=1)
    nb.make_notices(host)
    with as_user(host, "dana") as dana:
        dana.bookings.delete(gone.id)
        dana.bookings.update(moved.id, BookingPatch(resources=[alloc(office.rooms[2])]))
    nb.make_notices(host)
    assert named(host) == ["Room 0 is booked", "Room 1 is booked"]
    with as_user(host, "alice") as alice:
        alice.resources.delete(office.rooms[0].id)
        alice.resources.delete(office.rooms[1].id)
    assert named(host) == ["Something is booked", "Something is booked"]


def test_an_anonymized_resources_name_goes_from_the_notices_that_named_it(db: Database, office: Office) -> None:
    """A person removed while they have bookings is kept, anonymized (M10 spec §3.11): the notices that named them,
    about a booking still there or one deleted since, say the kind's word instead, not even the new name."""
    host = scheduler(db, Names())
    with as_user(host, "dana") as dana:
        book(dana, office.meeting, office.bob, booked_for="bob")
        gone = book(dana, office.meeting, office.bob, booked_for="bob", day=1)
    nb.make_notices(host)
    with as_user(host, "dana") as dana:
        dana.bookings.delete(gone.id)
    nb.make_notices(host)
    assert named(host) == ["Bob is booked", "Bob is booked"]
    with as_user(host, "alice") as alice:
        alice.resources.anonymize(office.bob.id)
    assert named(host) == ["Something is booked", "Something is booked"]


def named(host: Scheduler) -> list[str]:
    """The titles of Bob's notices from `Names`."""
    return sorted(item.title for item in inbox(host, "bob") if item.kind == "names.booked")


def test_a_job_asks_the_host_of_each_user_once(db: Database, office: Office) -> None:
    """A series deleted with its occurrences: Gina heard of each, and the job that tells of the deletion checks her
    against each, asking the host for her once."""

    class Counting(Host):
        def __init__(self) -> None:
            super().__init__()
            self.asked: Counter[str] = Counter()

        def get_user(self, tenant_id: str, user_id: str) -> User | None:
            self.asked[user_id] += 1
            return super().get_user(tenant_id, user_id)

    hooks = Counting()
    host = scheduler(db, Pings(("gina", "people")), hooks=hooks)
    with as_user(host, "alice") as alice:
        alice.role_assignments.create(
            assigned(alice.roles.create(RoleIn(name="Looker", permissions=["workspace.view"])).id, "gina", office)
        )
    with as_user(host, "dana") as dana:
        series = dana.series.create(
            SeriesIn(booking_type_id=office.meeting.id, start=at(9), end=at(10), rule="FREQ=WEEKLY;COUNT=3",
                     time_zone="UTC", resources=[alloc(office.bob)])
        )  # fmt: skip
    nb.make_notices(host)
    assert len([item for item in inbox(host, "gina") if item.kind == "pings.booked"]) == 3
    with as_user(host, "dana") as dana:
        dana.series.delete(series.id)
    hooks.asked.clear()
    nb.make_notices(host)
    assert hooks.asked and max(hooks.asked.values()) == 1, hooks.asked


def test_a_recipients_row_keeps_no_copy_of_the_notices_values(db: Database, office: Office) -> None:
    host = scheduler(db, Pings(events=("booking.deleted",)))
    delete_one(host, office, office.meeting)
    assert set(rows(db)) == {"bob"} and "values" not in json.dumps(rows(db))


def test_a_deletion_keeps_the_kinds_own_values(db: Database, office: Office) -> None:
    """A kind's own values (a product's `{resource}`: whose booking it was) show with a deletion as its type does, to
    who could see it then."""
    host = scheduler(db, Pings(events=("booking.deleted",)))
    delete_one(host, office, office.meeting)
    assert told(host, "bob", "pings.booked").lines == ["Extra: x", "What: Meeting"]


def test_what_was_kept_goes_with_the_notice_and_with_the_user(db: Database, office: Office) -> None:
    host = scheduler(db)
    delete_one(host, office, office.meeting)
    assert set(rows(db)) == {"bob"}
    later = Scheduler(db, Host(), load_entry_points=False, clock=lambda: NOW + timedelta(days=91))
    assert later.prune_notices() > 0
    assert rows(db) == {}
    delete_one(host, office, office.meeting)
    assert set(rows(db)) == {"bob"}
    with as_user(host, "alice") as alice:
        alice.purge_user("bob")
    assert rows(db) == {}


ROLES = {"viewer": ["workspace.view"], "nurse": ["workspace.view", "booking.view_private"], "nobody": []}


@pytest.mark.parametrize(
    ("private_type", "private_field", "role"), list(itertools.product((False, True), (False, True), ROLES))
)
def test_only_who_could_see_it_hears_and_nothing_else_is_kept(
    db: Database, office: Office, private_type: bool, private_field: bool, role: str
) -> None:
    """Gina is named by the kind itself: she is a recipient only if she could view the booking, and whatever she
    could see, the notice keeps no description, field or comment, nor a private type's name."""
    pings = Pings(("gina",), events=("booking.deleted",))
    host = scheduler(db, pings)
    with as_user(host, "alice") as alice:
        field = FieldDef(key="code", label="Code", type=FieldType.TEXT, private=private_field)
        type_ = booking_type(
            alice, office.ws, "M-type", approval="required", field_defs=[field],
            privacy="private" if private_type else "public", private_label="Away" if private_type else "",
        )  # fmt: skip
        if ROLES[role]:
            made = alice.roles.create(RoleIn(name=role, permissions=ROLES[role]))
            give(alice, made.id, "user", "gina", office.ws)
    with as_user(host, "bob") as bob:
        booked = book(bob, type_, office.bob, booked_for="bob", description="M-desc", fields={"code": "M-field"})
    with as_user(host, "alice") as alice:
        alice.bookings.approve(booked.id, "M-comment")
        alice.bookings.delete(booked.id)
    nb.make_notices(host)
    nb.deliver(host)
    could = role == "nurse" or (role == "viewer" and not private_type)
    assert ("gina" in rows(db)) is could
    hers: Sequence[object] = [d for d in pings.delivered if d.recipient.id == "gina"]
    assert len(hers) == int(could)
    shown = json.dumps(rows(db)) + "".join(i.model_dump_json() for i in inbox(host, "gina") if "deleted" in i.kind)
    shown += "".join(repr(d.texts("en", "UTC")) for d in pings.delivered if d.kind != "booking.approved")
    hidden = (*MARKERS, "M-type") if private_type else MARKERS
    assert [marker for marker in hidden if marker in shown] == []


def test_another_tenants_user_of_the_same_name_reads_none_of_it(db: Database, office: Office) -> None:
    host = scheduler(db)
    delete_one(host, office, office.meeting)
    with host.session("globex", User(id="bob")) as s:
        assert s.notices.list().items == []
