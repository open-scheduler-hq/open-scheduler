"""Delivering notices (M7 spec §2.5, §2.6): one job per recipient and channel, each reading the subject as the
recipient may see it now, at one of three levels, with everything it holds cut to that level."""

import itertools
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import TYPE_CHECKING

import pytest
from sqlalchemy import delete, select

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import Forbidden, NotFound
from open_scheduler.hooks import Hooks, User
from open_scheduler.plugins import Delivery, GiveUp, NotificationChannel, Retry, hookimpl
from open_scheduler.schemas import BookingIn, BookingOut, BookingTypePatch, PrivateBookingOut, RoleIn, WorkspacePatch
from open_scheduler.service import Scheduler, SchedulerSession, jobs, notices
from open_scheduler.storage import Database
from open_scheduler.storage.models import Job, NoticeRecipient

from . import notice_build as nb

if TYPE_CHECKING:
    from open_scheduler.service.context import Context
from .build import booking_type
from .notice_build import Host, NoGetUser, Office, Pings, as_user, book

NOW = datetime(2026, 12, 7, tzinfo=UTC)


@pytest.fixture
def office(db: Database) -> Office:
    return nb.make_office(db)


def scheduler(db: Database, *plugins: object, hooks: Hooks | None = None) -> Scheduler:
    host = hooks if hooks is not None else Host()
    return Scheduler(db, host, plugins=list(plugins), load_entry_points=False, clock=lambda: NOW)


def delivered(pings: Pings, kind: str = "pings.booked") -> dict[str, Delivery]:
    return {d.recipient.id: d for d in pings.delivered if d.kind == kind}


def assign(s: SchedulerSession, permissions: list[str], user: str, office: Office) -> uuid.UUID:
    """A role with `permissions` for `user` in the workspace; the assignment's id."""
    role = s.roles.create(RoleIn(name=f"{user} {len(permissions)} {uuid.uuid4().hex[:6]}", permissions=permissions))
    from open_scheduler.schemas import Principal, RoleAssignmentIn

    given = s.role_assignments.create(
        RoleAssignmentIn(role_id=role.id, principal=Principal(kind="user", id=user), workspace_id=office.ws.id)
    )
    return given.id


# --- one delivery per recipient and channel -----------------------------------------------------------------------


def test_each_recipient_gets_a_delivery_through_each_channel(db: Database, office: Office) -> None:
    pings = Pings(("people", "approvers"))
    host = scheduler(db, pings)
    with as_user(host, "dana") as dana:
        made = book(dana, office.leave, office.bob, booked_for="bob")
    nb.make_notices(host)
    assert set(nb.deliver(host)) == {"done"}
    by = delivered(pings)
    assert set(by) == {"bob", "alice", "chris", "frank"}
    bob = by["bob"]
    assert (bob.level, bob.kind, bob.recipient, bob.workspace_name, bob.actor_name) == (
        "full", "pings.booked", User(id="bob", display_name="Bob"), "Team", "Dana"
    )  # fmt: skip
    assert isinstance(bob.subject, BookingOut) and bob.subject.id == made.id
    assert bob.texts("en", "UTC").title == "Dana pinged you"
    assert bob.texts("en", "UTC").lines == ("Extra: x", "What: Leave")
    assert bob.texts("de", "UTC").title == "Dana hat Sie angepingt"
    built_in = delivered(pings, "booking.booked_for_you")["bob"]  # the built-in kinds go through it too
    assert built_in.texts("en", "Europe/Berlin").title == "A booking was made for you"


def test_a_delivery_names_the_notices_tenant(db: Database, office: Office) -> None:
    """A channel links into the notice's organization and reads the host's data for it (M7 part E)."""
    pings = Pings(("people", "approvers"))
    host = scheduler(db, pings)
    with as_user(host, "dana") as dana:
        book(dana, office.leave, office.bob, booked_for="bob")
    nb.make_notices(host)
    nb.deliver(host)
    assert {d.tenant_id for d in pings.delivered} == {nb.TENANT}


def test_the_jobs_are_one_per_recipient_and_channel_in_their_lane(db: Database, office: Office) -> None:
    host = scheduler(db, Pings(("people",)))
    with as_user(host, "dana") as dana:
        book(dana, office.meeting, office.bob, booked_for="bob")
    nb.make_notices(host)
    sms = nb.notice_jobs(db, "notices.pings.sms")
    assert [(j.lane, j.payload["user_id"]) for j in sms] == [("notices.pings.sms", "bob")] * 2  # pings and built-in


# --- levels -------------------------------------------------------------------------------------------------------


def test_losing_view_private_before_delivery_gives_the_private_block(db: Database, office: Office) -> None:
    pings = Pings(("gina",))
    host = scheduler(db, pings)
    with as_user(host, "alice") as alice:
        assign(alice, ["workspace.view"], "gina", office)
        nurse = assign(alice, ["booking.view_private"], "gina", office)
    with as_user(host, "bob") as bob:
        made = book(bob, office.sick, office.bob, booked_for="bob", description="Flu")
    nb.make_notices(host)
    with as_user(host, "alice") as alice:
        alice.role_assignments.delete(nurse)
    nb.deliver(host)
    gina = delivered(pings)["gina"]
    assert gina.level == "private"
    assert isinstance(gina.subject, PrivateBookingOut)
    assert gina.subject == PrivateBookingOut(
        id=gina.subject.id, resources=made.resources, start=made.start, end=made.end, label=""
    )  # fmt: skip
    assert (gina.workspace_name, gina.actor_name, gina.comment) == ("Team", "Bob", None)
    texts = gina.texts("en", "UTC")
    assert texts.lines == ()  # neither the type's name nor the kind's own values
    assert "Flu" not in repr(gina)


def test_a_type_made_private_before_delivery_gives_its_label(db: Database, office: Office) -> None:
    pings = Pings(("eve",))
    host = scheduler(db, pings)
    with as_user(host, "dana") as dana:
        book(dana, office.meeting, office.rooms[0], description="Board")
    nb.make_notices(host)
    with as_user(host, "alice") as alice:
        alice.booking_types.update(office.meeting.id, BookingTypePatch(privacy="private", private_label="Away"))
    nb.deliver(host)
    eve = delivered(pings)["eve"]
    assert eve.level == "private"
    assert isinstance(eve.subject, PrivateBookingOut) and eve.subject.label == "Away"


def test_a_deleted_booking_gives_ids_with_names_only_to_who_may_view_the_workspace(
    db: Database, office: Office
) -> None:
    pings = Pings(("eve", "gina"))
    host = scheduler(db, pings)
    with as_user(host, "alice") as alice:
        viewer = assign(alice, ["workspace.view"], "gina", office)
    with as_user(host, "dana") as dana:
        made = book(dana, office.meeting, office.rooms[0])
    nb.make_notices(host)
    with as_user(host, "dana") as dana:
        dana.bookings.delete(made.id)
    with as_user(host, "alice") as alice:
        alice.role_assignments.delete(viewer)
    nb.deliver(host)
    eve, gina = delivered(pings)["eve"], delivered(pings)["gina"]
    assert (eve.level, eve.subject, eve.workspace_name, eve.actor_name) == ("ids", None, "Team", "Dana")
    assert (gina.level, gina.subject, gina.workspace_name, gina.actor_name) == ("ids", None, None, None)
    assert gina.workspace_id == office.ws.id
    assert gina.texts("en", "UTC").title == "Someone pinged you"  # a title's missing value: its neutral word
    assert gina.texts("en", "UTC").lines == ()


def test_the_comment_goes_only_to_whom_the_api_shows_it(db: Database, office: Office) -> None:
    pings = Pings(("people", "eve"), events=("booking.approved",))
    host = scheduler(db, pings)
    with as_user(host, "bob") as bob:
        made = book(bob, office.leave, office.bob, booked_for="bob")
    with as_user(host, "chris") as chris:
        chris.bookings.approve(made.id, "enjoy")
    nb.make_notices(host)
    nb.deliver(host)
    bob, eve = delivered(pings)["bob"], delivered(pings)["eve"]
    assert (bob.level, bob.comment) == ("full", "enjoy")
    assert bob.texts("en", "UTC").lines == ("Extra: x", "What: Leave", "Comment: enjoy")
    assert (eve.level, eve.comment) == ("full", None)  # a viewer, not involved, not an approver
    assert eve.texts("en", "UTC").lines == ("Extra: x", "What: Leave")
    approved = delivered(pings, "booking.approved")["bob"].texts("en", "UTC")
    assert "Comment: enjoy" in approved.lines and "What: Leave" in approved.lines


def test_a_series_is_delivered_as_the_series(db: Database, office: Office) -> None:
    from .series_build import series_in

    pings = Pings()
    host = scheduler(db, pings)
    with as_user(host, "dana") as dana:
        made = dana.series.create(
            series_in(office.meeting, nb.at(9), nb.at(10), office.bob, rule="FREQ=WEEKLY;COUNT=2", booked_for="bob")
        )
    nb.make_notices(host)
    with as_user(host, "alice") as alice:
        alice.booking_types.update(office.meeting.id, BookingTypePatch(privacy="private"))
    nb.deliver(host)
    bob = delivered(pings, "series.booked_for_you")["bob"]
    assert bob.level == "full" and bob.subject is not None and bob.subject.id == made.id  # bob is involved


# --- the jobs -----------------------------------------------------------------------------------------------------


@dataclass
class Flaky:
    """A second channel, `flaky.push`, raising `raises` each time."""

    raises: BaseException
    tried: list[Delivery] = field(default_factory=lambda: [])

    OPEN_SCHEDULER_NAME = "flaky"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def _deliver(self, delivery: Delivery) -> None:
        self.tried.append(delivery)
        raise self.raises

    @hookimpl
    def notification_channels(self) -> list[NotificationChannel]:
        return [NotificationChannel("flaky.push", self._deliver)]


def _outcomes(db: Database) -> dict[str, tuple[str, int]]:
    with db.system_session() as s:
        found = s.scalars(select(Job).where(Job.kind.like("notices.%.%"), Job.kind != notices.MAKE))
        return {j.kind: (j.status, j.attempts) for j in found}


def test_one_channel_retrying_holds_up_no_other(db: Database, office: Office) -> None:
    pings, flaky = Pings(("eve",)), Flaky(Retry("the push service is down"))
    host = scheduler(db, pings, flaky)
    with as_user(host, "dana") as dana:
        book(dana, office.meeting, office.rooms[0])
    nb.make_notices(host)
    assert sorted(nb.deliver(host)) == ["done", "retried"]
    assert set(delivered(pings)) == {"eve"} and len(flaky.tried) == 1
    assert _outcomes(db) == {"notices.pings.sms": ("done", 1), "notices.flaky.push": ("queued", 1)}


def test_giving_up_fails_the_delivery_at_once(db: Database, office: Office) -> None:
    host = scheduler(db, Pings(("eve",)), Flaky(GiveUp("no device")))
    with as_user(host, "dana") as dana:
        book(dana, office.meeting, office.rooms[0])
    nb.make_notices(host)
    nb.deliver(host)
    assert _outcomes(db)["notices.flaky.push"] == ("failed", 1)


def test_a_recipient_gone_gives_up(db: Database, office: Office) -> None:
    pings = Pings(("eve",))
    host = scheduler(db, pings)
    with as_user(host, "dana") as dana:
        book(dana, office.meeting, office.rooms[0])
    nb.make_notices(host)
    with db.session(nb.TENANT) as s:
        s.execute(delete(NoticeRecipient))
        s.commit()
    assert nb.deliver(host) == ["failed"]
    assert pings.delivered == []


def test_a_user_the_host_no_longer_knows_gives_up(db: Database, office: Office) -> None:
    pings, host_hooks = Pings(("eve",)), Host()
    host = scheduler(db, pings, hooks=host_hooks)
    with as_user(host, "dana") as dana:
        book(dana, office.meeting, office.rooms[0])
    nb.make_notices(host)
    del host_hooks.known["eve"]
    assert nb.deliver(host) == ["failed"]


class ActorUnknowable(Host):
    """`get_user` raises for Dana, the actor, every time."""

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        if user_id == "dana":
            raise LookupError("dana's directory entry is broken")
        return super().get_user(tenant_id, user_id)


def test_an_actor_whose_name_cant_be_looked_up_is_named_by_id(db: Database, office: Office) -> None:
    """The actor's name is cosmetic; a lookup that raises names them by id, it doesn't fail the
    delivery."""
    pings = Pings(("eve",))
    host = scheduler(db, pings, hooks=ActorUnknowable())
    with as_user(host, "dana") as dana:
        book(dana, office.meeting, office.rooms[0])
    nb.make_notices(host)
    assert nb.deliver(host) == ["done"]
    assert delivered(pings)["eve"].actor_name == "dana"


def test_a_run_without_get_user_retries(db: Database, office: Office) -> None:
    host = scheduler(db, Pings(("eve",)))
    with as_user(host, "dana") as dana:
        book(dana, office.meeting, office.rooms[0])
    nb.make_notices(host)
    bare = scheduler(db, Pings(("eve",)), hooks=NoGetUser())
    assert "notices.pings.sms" not in bare.kinds  # never claimed there
    kinds = {"notices.pings.sms": host.kinds["notices.pings.sms"]}
    (claimed,) = jobs.claim(db, NOW, limit=1, kinds=kinds)
    run = host.kinds["notices.pings.sms"].run
    with pytest.raises(Retry):
        run(jobs.Running(claimed, host_context(bare, claimed.tenant_id), bare))


def host_context(scheduler: Scheduler, tenant: str) -> "Context":
    from open_scheduler.service.context import Context
    from open_scheduler.service.jobs import SYSTEM_USER

    return Context(scheduler.db, tenant, SYSTEM_USER, None, scheduler.plugins, scheduler.clock)


# --- the privacy property -----------------------------------------------------------------------------------------

SECRET = FieldDef(key="code", label="Code", type=FieldType.TEXT, private=True)
OPEN = FieldDef(key="code", label="Code", type=FieldType.TEXT)
MARKERS = ("M-desc", "M-field", "M-comment", "M-type")
ROLES = {
    "viewer": ["workspace.view"],
    "approver": ["workspace.view", "booking.approve"],
    "nurse": ["workspace.view", "booking.view_private", "booking.approve"],
}
CHANGES = ("none", "type made private", "role removed", "deleted")


def _oracle(host: Scheduler, booking_id: uuid.UUID) -> str:
    """What gina's API shows of the booking: the booking, its type and its history, or nothing."""
    with as_user(host, "gina") as gina:
        try:
            booking = gina.bookings.get(booking_id)
        except (Forbidden, NotFound):
            return ""
        type_ = gina.booking_types.get(booking.booking_type_id)
        history = gina.bookings.history(booking_id)
        return booking.model_dump_json() + type_.model_dump_json() + history.model_dump_json()


@pytest.mark.parametrize(
    ("private_type", "private_field", "role", "change"),
    list(itertools.product((False, True), (False, True), ROLES, CHANGES)),
)
def test_no_delivery_shows_what_the_api_hides(
    db: Database, office: Office, private_type: bool, private_field: bool, role: str, change: str
) -> None:
    pings = Pings(("gina",), events=("booking.approved",))
    host = scheduler(db, pings)
    with as_user(host, "alice") as alice:
        type_ = booking_type(
            alice, office.ws, "Type M-type", approval="required", field_defs=[SECRET if private_field else OPEN],
            privacy="private" if private_type else "public",
        )  # fmt: skip
        given = assign(alice, ROLES[role], "gina", office)
    with as_user(host, "bob") as bob:
        made = book(bob, type_, office.bob, booked_for="bob", description="M-desc", fields={"code": "M-field"})
    with as_user(host, "alice") as alice:
        alice.bookings.approve(made.id, "M-comment")
    nb.make_notices(host)
    then = _oracle(host, made.id)
    with as_user(host, "alice") as alice:
        if change == "type made private":
            alice.booking_types.update(type_.id, BookingTypePatch(privacy="private"))
        elif change == "role removed":
            alice.role_assignments.delete(given)
        elif change == "deleted":
            alice.bookings.delete(made.id)
    nb.deliver(host)
    # A deleted booking's notice says what its reader could see of it when it was made (its type, its times): the API
    # showed them that then, and can't be asked now.
    shown = then if change == "deleted" else _oracle(host, made.id)
    if not private_type or role == "nurse":  # Gina could view it when the notice was made
        assert set(delivered(pings)) == {"gina"}
    for delivery in delivered(pings).values():
        held = repr(delivery) + "".join(repr(delivery.texts(locale, "UTC")) for locale in ("en", "de"))
        leaked = [marker for marker in MARKERS if marker in held and marker not in shown]
        assert leaked == [], (delivery.level, leaked)


def test_a_delivery_shows_a_day_booking_as_days_in_the_workspaces_zone(db: Database, office: Office) -> None:
    """An email to someone without a zone of their own said "22 Dec 23:00 – 2 Jan
    23:00" (UTC) for a vacation of 23 Dec – 2 Jan in Berlin."""
    from .build import alloc

    pings = Pings(("people",))
    host = scheduler(db, pings)
    with as_user(host, "alice") as alice:
        alice.workspaces.update(office.ws.id, WorkspacePatch(time_zone="Europe/Berlin"))
        days = booking_type(alice, office.ws, "Vacation", granularity="day")
        start, end = datetime(2026, 12, 22, 23, tzinfo=UTC), datetime(2027, 1, 2, 23, tzinfo=UTC)
        alice.bookings.create(BookingIn(booking_type_id=days.id, start=start, end=end, resources=[alloc(office.bob)]))
        hour = (datetime(2027, 6, 14, 7, tzinfo=UTC), datetime(2027, 6, 14, 8, tzinfo=UTC))
        meeting = BookingIn(
            booking_type_id=office.meeting.id, start=hour[0], end=hour[1], resources=[alloc(office.bob)]
        )
        alice.bookings.create(meeting)
    nb.make_notices(host)
    nb.deliver(host)
    lines = sorted(d.texts("en", None).lines[0] for d in pings.delivered if d.kind == "booking.booked_for_you")
    assert lines == [
        "When: Monday, June 14, 2027, 09:00 – Monday, June 14, 2027, 10:00",
        "When: Wednesday, December 23, 2026 – Saturday, January 2, 2027",
    ]
