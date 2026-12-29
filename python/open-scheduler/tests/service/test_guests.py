"""Guests: people without an account whom a plugin books for (M10 spec §6.5). A guest is one of the library's own user
ids, so the rules and quotas count them as any person, no host is asked about them, and only a plugin books for one;
the public routes that do it work as the plugin, through `Scheduler.plugin_session`."""

import uuid
from collections.abc import Collection
from datetime import datetime

import pytest
from fastapi import Request
from pydantic import ValidationError
from sqlalchemy import select, update

from open_scheduler.engine import BookingStatus
from open_scheduler.engine.approval import field_principals
from open_scheduler.errors import Conflict, Forbidden, NotFound, RuleRejected
from open_scheduler.hooks import AuthCheck, User, VisitorEmail, VisitorHost, guest_user_id, is_guest, reserved_user_id
from open_scheduler.permissions import decide
from open_scheduler.plugins import hookimpl
from open_scheduler.schemas import (
    AllocationIn,
    BookingIn,
    BookingPatch,
    QuotaIn,
    QuotaRecomputeIn,
    ResourceIn,
    ResourcePatch,
    SeriesIn,
    SeriesPatch,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, Job, NoticeRecipient, Resource

from .build import booking_type, place, resource, workspace
from .group_build import GroupHost
from .privacy_build import hookless
from .test_handover import NOW, hours

GUEST = guest_user_id(uuid.UUID("018f3e5a-0000-7000-8000-000000000001"))
MIA = User(id="mia")


class Desk:
    """A plugin with nothing but its name."""

    OPEN_SCHEDULER_NAME = "desk"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {}


class Host:
    """Hooks that know everybody, allow what the roles allow, and record whom they were asked about."""

    def __init__(self) -> None:
        self.asked: list[str] = []

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return MIA

    def authorize(self, check: AuthCheck) -> bool:
        return True

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        self.asked.append(user_id)
        return User(id=user_id, display_name=user_id)


class Welcoming(Host):
    """The same, and it takes visitors."""

    def visitor_organization(self, tenant_id: str) -> str | None:
        return "Acme" if tenant_id == "acme" else None

    def visitors_welcome(self, tenant_id: str, product: str) -> bool:
        return (tenant_id, product) == ("acme", "equipment")

    def visitor_address(self, request: Request) -> str:
        return "somewhere"

    def visitor_url(self, path: str) -> str:
        return f"https://acme.example/{path}"

    def visitor_email_ready(self) -> bool:
        return True

    def email_visitor(self, tenant_id: str, email: VisitorEmail) -> None:
        return None

    def withdraw_visitor_emails(self, tenant_id: str, about: Collection[str]) -> None:
        return None


class Lab:
    def __init__(self, s: SchedulerSession) -> None:
        self.ws = workspace(s, "Rooms", time_zone="UTC")
        self.room = resource(s, "Blue room")
        place(s, self.ws, self.room)
        self.type = booking_type(s, self.ws)

    def body(self, start: datetime, end: datetime, **more: object) -> BookingIn:
        return BookingIn.model_validate(
            {
                "booking_type_id": self.type.id,
                "start": start,
                "end": end,
                "resources": [AllocationIn(resource_id=self.room.id)],
                **more,
            }
        )


@pytest.fixture
def host() -> Host:
    return Host()


@pytest.fixture
def scheduler(db: Database, host: Host) -> Scheduler:
    return Scheduler(db, host, clock=lambda: NOW, plugins=[Desk()], load_entry_points=False)


@pytest.fixture
def lab(db: Database) -> Lab:
    with hookless(db) as setup:
        return Lab(setup)


# --- the ids ----------------------------------------------------------------------------------------------------------


def test_a_guests_id_is_the_librarys_own_so_no_host_user_can_have_it() -> None:
    assert is_guest(GUEST) and reserved_user_id(GUEST)
    assert not is_guest("mia") and not is_guest(None) and not is_guest("open-scheduler") and not is_guest("plugin:desk")


def test_a_guest_never_approves_through_a_field_that_names_them() -> None:
    users, _ = field_principals([[{"kind": "user", "id": GUEST}, {"kind": "user", "id": "mia"}]])
    assert users == {"mia"}


def test_the_host_is_never_asked_about_a_guest(scheduler: Scheduler, host: Host) -> None:
    assert scheduler.get_user("acme", GUEST) is None
    assert host.asked == []


# --- a session as the plugin ------------------------------------------------------------------------------------------


def test_a_plugin_books_for_a_guest_and_the_rules_hold(scheduler: Scheduler, lab: Lab) -> None:
    with scheduler.plugin_session("acme", "desk") as s:
        made = s.bookings.create(lab.body(NOW + hours(1), NOW + hours(2), booked_for=GUEST, status="requested"))
        assert (made.booked_for, made.created_by, made.status) == (GUEST, "plugin:desk", BookingStatus.REQUESTED)
        with pytest.raises(Conflict):  # a request holds its time, as anyone's
            s.bookings.create(lab.body(NOW + hours(1), NOW + hours(2), booked_for=GUEST))


def test_a_limit_per_person_counts_a_guest_by_themselves(scheduler: Scheduler, lab: Lab) -> None:
    other = guest_user_id(uuid.uuid4())
    with scheduler.plugin_session("acme", "desk") as s:
        limit = {"workspace_id": lab.ws.id, "name": "2 h", "booking_type_ids": [lab.type.id]}
        s.quotas.create(
            QuotaIn.model_validate({**limit, "unit": "hours", "per": "user", "period": "week", "allowance": 2})
        )
        s.bookings.create(lab.body(NOW + hours(1), NOW + hours(3), booked_for=GUEST))
        with pytest.raises(RuleRejected):
            s.bookings.create(lab.body(NOW + hours(4), NOW + hours(5), booked_for=GUEST))
        s.bookings.create(lab.body(NOW + hours(4), NOW + hours(5), booked_for=other))


def test_a_guest_is_in_no_group_and_no_host_is_asked_about_them(db: Database, lab: Lab) -> None:
    class Groups(GroupHost):
        """It would put anyone it's asked about into the group, and say so of whom."""

        def get_user(self, tenant_id: str, user_id: str) -> User | None:
            self.asked.append(user_id)
            return User(id=user_id, groups=("lab-a",))

        def last_known_groups(self, tenant_id: str, user_id: str) -> Collection[str] | None:
            self.asked.append(user_id)
            return ("lab-a",)

    host = Groups()
    scheduler = Scheduler(db, host, clock=lambda: NOW, plugins=[Desk()], load_entry_points=False)
    limit = {"workspace_id": lab.ws.id, "name": "1 h", "booking_type_ids": [lab.type.id], "group_ids": ["lab-a"]}
    with scheduler.plugin_session("acme", "desk") as s:
        quota = s.quotas.create(
            QuotaIn.model_validate({**limit, "unit": "hours", "per": "group", "period": "week", "allowance": 1})
        )
        guests = s.bookings.create(lab.body(NOW + hours(1), NOW + hours(4), booked_for=GUEST))
        s.bookings.update(guests.id, BookingPatch(end=NOW + hours(5)))
        s.quotas.recompute(quota.id, QuotaRecomputeIn())
        assert host.asked == []
        with pytest.raises(RuleRejected):  # the limit holds: for somebody the host does know
            s.bookings.create(lab.body(NOW + hours(6), NOW + hours(8), booked_for="mia"))
        assert host.asked == ["mia"]


def test_a_plugins_session_sees_its_own_tenant_only(scheduler: Scheduler, lab: Lab) -> None:
    with scheduler.plugin_session("beta", "desk") as s, pytest.raises(NotFound):
        s.resources.get(lab.room.id)


def test_a_session_as_a_plugin_that_isnt_active_is_refused(scheduler: Scheduler) -> None:
    with pytest.raises(ValueError, match="no active plugin"), scheduler.plugin_session("acme", "nobody"):
        pass


# --- only a plugin books for one --------------------------------------------------------------------------------------


def test_nobody_else_books_for_a_guest(scheduler: Scheduler, lab: Lab) -> None:
    with scheduler.session("acme", MIA) as s:
        with pytest.raises(Forbidden) as refused:
            s.bookings.create(lab.body(NOW + hours(1), NOW + hours(2), booked_for=GUEST))
        assert refused.value.code == "plugin.only"
        mine = s.bookings.create(lab.body(NOW + hours(1), NOW + hours(2)))
        with pytest.raises(Forbidden) as refused:
            s.bookings.update(mine.id, BookingPatch(booked_for=GUEST))
        assert refused.value.code == "plugin.only"
        weekly = "FREQ=WEEKLY;COUNT=2"
        body = lab.body(NOW + hours(5), NOW + hours(6)).model_dump(exclude_unset=True)
        with pytest.raises(Forbidden) as refused:
            s.series.create(SeriesIn.model_validate({**body, "rule": weekly, "booked_for": GUEST}))
        assert refused.value.code == "plugin.only"
        series = s.series.create(SeriesIn.model_validate({**body, "rule": weekly}))
        with pytest.raises(Forbidden) as refused:
            s.series.update(series.id, SeriesPatch(booked_for=GUEST))
        assert refused.value.code == "plugin.only"


@pytest.mark.parametrize("user_id", [GUEST, "open-scheduler", "plugin:desk"])
def test_no_resource_is_a_guest_nor_another_of_the_librarys_own(user_id: str) -> None:
    for model, body in ((ResourceIn, {"resource_type_id": uuid.uuid4(), "name": "Vera"}), (ResourcePatch, {})):
        with pytest.raises(ValidationError) as refused:
            model.model_validate({**body, "user_id": user_id})
        [error] = refused.value.errors()
        assert (error["loc"], error["type"], error.get("ctx")) == (
            ("user_id",),
            "value.invalid",
            {"reason": "reserved"},
        )


def test_a_booking_for_whom_its_row_is_isnt_a_guests_either(scheduler: Scheduler, db: Database, lab: Lab) -> None:
    """A row that names a guest, stored before that was refused: a booking on it that names nobody is for its user."""
    with db.session("acme") as stored, stored.begin():
        stored.execute(update(Resource).where(Resource.id == lab.room.id).values(user_id=GUEST))
    body = lab.body(NOW + hours(1), NOW + hours(2))
    weekly = {**body.model_dump(exclude_unset=True), "rule": "FREQ=WEEKLY;COUNT=2"}
    with scheduler.session("acme", MIA) as s:
        for book in (lambda: s.bookings.create(body), lambda: s.series.create(SeriesIn.model_validate(weekly))):
            with pytest.raises(Forbidden) as refused:
                book()
            assert refused.value.code == "plugin.only"


def test_a_member_changes_a_guests_booking_and_it_stays_theirs(scheduler: Scheduler, lab: Lab) -> None:
    with scheduler.plugin_session("acme", "desk") as s:
        made = s.bookings.create(lab.body(NOW + hours(1), NOW + hours(2), booked_for=GUEST))
    with scheduler.session("acme", MIA) as s:
        moved = s.bookings.update(made.id, BookingPatch(end=NOW + hours(3), booked_for=GUEST))
        assert moved.booked_for == GUEST
        assert s.bookings.update(made.id, BookingPatch(booked_for="mia")).booked_for == "mia"


def test_no_notice_goes_to_a_guest_and_the_host_isnt_asked_for_them(
    scheduler: Scheduler, db: Database, host: Host, lab: Lab
) -> None:
    with scheduler.plugin_session("acme", "desk") as s:
        made = s.bookings.create(lab.body(NOW + hours(1), NOW + hours(2), booked_for=GUEST, status="requested"))
    with scheduler.session("acme", MIA) as s:
        s.bookings.approve(made.id)
    scheduler.run_due_jobs()
    with db.session("acme") as s:
        assert GUEST not in set(s.scalars(select(NoticeRecipient.user_id)))
        assert "failed" not in set(s.scalars(select(Job.status)))
        actors = list(s.scalars(select(Event.actor).where(Event.type == "booking.created")))
    assert actors == ["plugin:desk"]
    assert GUEST not in host.asked


# --- the host that takes visitors -------------------------------------------------------------------------------------


def test_a_host_takes_visitors_only_with_every_method(db: Database, scheduler: Scheduler) -> None:
    assert scheduler.visitor_host is None  # these hooks have none of them
    assert Scheduler(db, load_entry_points=False).visitor_host is None  # nor do scripts, without hooks
    welcoming = Scheduler(db, Welcoming(), plugins=[Desk()], load_entry_points=False)
    assert isinstance(welcoming.visitor_host, VisitorHost)
    with welcoming.session("acme", MIA) as s:
        assert s.visitor_host is welcoming.visitor_host
    with welcoming.plugin_session("acme", "desk") as s:
        assert s.visitor_host is welcoming.visitor_host


def test_an_email_to_a_visitor_shows_neither_address_nor_link_in_a_log() -> None:
    email = VisitorEmail(
        to="mia@x.example",
        locale="en",
        title="Confirm",
        lines=("Blue room",),
        about="visit-1",
        action="Open",
        url="https://a/#code=s3",
    )
    assert "mia" not in repr(email) and "s3" not in repr(email)


def test_the_default_rules_give_a_guest_nothing() -> None:
    check = AuthCheck("acme", User(id=GUEST), "tenant.admin", None)
    assert decide(check) is False
