"""Checking out and returning (M8 spec §5.1; part D plan decisions 1–10, 20a, 32–34): the states and refusals, who may
hand over under `staff` and `self`, returning early with `release`, the history and the events. `decide()` answers
the checks, as a host using the model does."""

from collections.abc import Callable, Generator, Iterator
from contextlib import ExitStack, contextmanager
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from open_scheduler.errors import Forbidden, InvalidState, ValidationFailed
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.permissions import PRESETS, decide
from open_scheduler.schemas import BookingPatch, BookingTypeOut, QuotaIn, ResourceOut, RoleOut, WorkspaceOut
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from .build import alloc, book, booking_type, place, resource, resource_type, workspace
from .privacy_build import hookless
from .series_build import Clock
from .test_decide_flows import DecideHooks, give

NOW = datetime(2027, 3, 1, 9, tzinfo=UTC)  # a Monday; Berlin is UTC+1
Users = Callable[[str], SchedulerSession]


class Hooks(DecideHooks):
    """`decide()`, and a host's refusal for users in `refused`."""

    def __init__(self) -> None:
        self.refused: set[str] = set()

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        return User(id=user_id, display_name=user_id.title())

    def authorize(self, check: AuthCheck) -> bool:
        if check.action == "booking.handover" and check.user.id in self.refused:
            return False
        return decide(check)


@pytest.fixture
def clock() -> Clock:
    return Clock(NOW)


@pytest.fixture
def hooks() -> Hooks:
    return Hooks()


@contextmanager
def sessions(db: Database, hooks: Hooks, clock: Clock) -> Generator[Users]:
    scheduler = Scheduler(db, hooks, clock=clock, load_entry_points=False)
    with ExitStack() as stack:
        yield lambda name: stack.enter_context(scheduler.session("acme", User(id=name)))


class Lab:
    """A Berlin lab: Alice owns the tenant; Hank holds the approver preset (with `booking.handover`); Mia and Max are
    members. Five laptops (a pool of 5), a microscope, and Mia's own row (a person); types for each handover mode."""

    def __init__(self, setup: SchedulerSession) -> None:
        self.presets: dict[str, RoleOut] = {str(r.preset): setup.roles.get(r.id) for r in setup.roles.presets()}
        self.ws: WorkspaceOut = workspace(setup, "Lab", time_zone="Europe/Berlin")
        device = resource_type(setup, "Device")
        person = resource_type(setup, "Person")
        self.laptops: ResourceOut = resource(setup, "Laptops", capacity=5, type_=device)
        self.scope: ResourceOut = resource(setup, "Microscope", type_=device)
        self.mia_row: ResourceOut = resource(setup, "Mia", type_=person, user_id="mia")
        for row in (self.laptops, self.scope, self.mia_row):
            place(setup, self.ws, row)
        self.staffed: BookingTypeOut = booking_type(setup, self.ws, "Loan", handover="staff", default_amount=1)
        self.desk: BookingTypeOut = booking_type(setup, self.ws, "Self service", handover="self")
        self.plain: BookingTypeOut = booking_type(setup, self.ws, "Meeting")
        self.daily: BookingTypeOut = booking_type(
            setup, self.ws, "Day loan", handover="staff", granularity="day", default_amount=1
        )
        self.quarter: BookingTypeOut = booking_type(
            setup, self.ws, "Short loan", handover="staff", granularity="minute", minute_step=15, default_amount=1
        )
        give(setup, self.presets["owner"], "alice")
        give(setup, self.presets["approver"], "hank", self.ws)
        for user in ("mia", "max"):
            give(setup, self.presets["member"], user, self.ws)


@pytest.fixture
def users(db: Database, hooks: Hooks, clock: Clock) -> Iterator[Users]:
    with sessions(db, hooks, clock) as found:
        yield found


@pytest.fixture
def lab(db: Database, users: Users) -> Lab:
    with hookless(db) as setup:
        return Lab(setup)


def loan(s: SchedulerSession, lab: Lab, start: datetime, end: datetime, **kw: object):
    """One laptop of the five."""
    return book(s, lab.staffed, start, end, alloc(lab.laptops, 1), **kw)


def events_of(db: Database, after: int = 0) -> list[str]:
    with db.session("acme") as session:
        return [e.type for e in session.scalars(select(Event).where(Event.seq > after).order_by(Event.seq))]


def last_seq(db: Database) -> int:
    with db.session("acme") as session:
        return max((e.seq for e in session.scalars(select(Event))), default=0)


def hours(n: float) -> timedelta:
    return timedelta(hours=n)


# --- the happy path -------------------------------------------------------------------------------------------------


def test_staff_check_out_and_return(users: Users, lab: Lab, db: Database, clock: Clock) -> None:
    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    hank = users("hank")
    seq = last_seq(db)
    out = hank.handover.check_out(made.id, comment="charger included")
    assert (out.checked_out_at, out.checked_out_by, out.returned_at, out.overdue) == (NOW, "hank", None, False)
    assert out.handover == "staff" and out.status == "confirmed" and out.version == made.version + 1
    clock.now = NOW + hours(5)
    back = hank.handover.return_(made.id, comment="all fine")
    assert (back.returned_at, back.returned_by, back.end) == (NOW + hours(5), "hank", NOW + hours(8))
    assert back.version == made.version + 2
    assert events_of(db, seq) == ["booking.checked_out", "booking.returned"]
    history = hank.bookings.history(made.id).items
    assert [(h.status, h.handover, h.user_id, h.comment) for h in history[-2:]] == [
        ("confirmed", "check_out", "hank", "charger included"),
        ("confirmed", "return", "hank", "all fine"),
    ]


def test_the_handler_reads_the_handover_comments(users: Users, lab: Lab) -> None:
    """Decision 20a: a holder of booking.handover reads the notes of another handler; Max, a member, doesn't."""
    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    users("alice").handover.check_out(made.id, comment="scratch on the lid")
    assert users("hank").bookings.history(made.id).items[-1].comment == "scratch on the lid"
    assert users("mia").bookings.history(made.id).items[-1].comment == "scratch on the lid"  # involved
    assert users("max").bookings.history(made.id).items[-1].comment is None


def test_a_handler_who_cant_approve_reads_only_the_handover_notes(users: Users, lab: Lab, db: Database) -> None:
    """Decision 20a: Desk staff hold booking.handover, not booking.approve: they read the handover notes, not the
    approval comments."""
    from open_scheduler.schemas import RoleIn

    with hookless(db) as setup:
        desk = setup.roles.create(RoleIn(name="Desk", permissions=["workspace.view", "booking.handover"]))
        give(setup, desk, "dora", lab.ws)
    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    users("dora").handover.check_out(made.id, comment="scratch on the lid")
    users("dora").handover.return_(made.id, comment="all back")
    rows = users("dora").bookings.history(made.id).items
    assert [(r.handover, r.comment) for r in rows] == [
        (None, None),
        ("check_out", "scratch on the lid"),
        ("return", "all back"),
    ]


def test_at_may_be_given_in_the_past(users: Users, lab: Lab) -> None:
    made = loan(users("mia"), lab, NOW - hours(2), NOW + hours(8))
    out = users("hank").handover.check_out(made.id, at=NOW - hours(1))
    assert out.checked_out_at == NOW - hours(1)
    back = users("hank").handover.return_(made.id, at=NOW - timedelta(minutes=30))
    assert back.returned_at == NOW - timedelta(minutes=30)


def test_a_check_out_may_be_before_the_start_or_after_the_end(users: Users, lab: Lab) -> None:
    early = loan(users("mia"), lab, NOW + hours(20), NOW + hours(30))
    assert users("hank").handover.check_out(early.id).checked_out_at == NOW
    late = loan(users("mia"), lab, NOW - hours(30), NOW - hours(2))
    out = users("hank").handover.check_out(late.id)
    assert out.overdue is True  # out, not returned, past its end


# --- refusals (decision 4) ------------------------------------------------------------------------------------------


def state_of(error: InvalidState) -> tuple[str, object]:
    return error.code, error.params.get("state")


def test_a_type_without_handover_refuses_a_check_out(users: Users, lab: Lab) -> None:
    made = book(users("mia"), lab.plain, NOW + hours(1), NOW + hours(2), lab.scope)
    with pytest.raises(InvalidState) as caught:
        users("hank").handover.check_out(made.id)
    assert caught.value.code == "handover.off"


def test_a_loan_stays_returnable_after_its_type_drops_handover(users: Users, lab: Lab) -> None:
    """Plan review I7: switching a type to `none` never strands a loan that is out."""
    from open_scheduler.schemas import BookingTypePatch

    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    users("hank").handover.check_out(made.id)
    users("alice").booking_types.update(lab.staffed.id, BookingTypePatch(handover="none"))
    assert users("hank").handover.return_(made.id).returned_by == "hank"


def test_at_in_the_future_is_refused(users: Users, lab: Lab) -> None:
    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    with pytest.raises(ValidationFailed) as caught:
        users("hank").handover.check_out(made.id, at=NOW + timedelta(minutes=2))
    assert [(i.code, i.path, i.params.get("reason")) for i in caught.value.issues] == [
        ("value.invalid", ("at",), "future")
    ]
    # a minute of clock drift is allowed
    assert users("hank").handover.check_out(made.id, at=NOW + timedelta(seconds=50)).checked_out_at is not None


def test_a_return_before_its_check_out_is_refused(users: Users, lab: Lab) -> None:
    made = loan(users("mia"), lab, NOW - hours(1), NOW + hours(8))
    users("hank").handover.check_out(made.id)
    with pytest.raises(ValidationFailed) as caught:
        users("hank").handover.return_(made.id, at=NOW - hours(1))
    assert [(i.code, i.path, i.params.get("reason")) for i in caught.value.issues] == [
        ("value.invalid", ("at",), "before_check_out")
    ]


def test_check_out_needs_a_confirmed_booking(users: Users, lab: Lab) -> None:
    from open_scheduler.schemas import BookingTypePatch

    users("alice").booking_types.update(lab.staffed.id, BookingTypePatch(approval="required"))
    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    assert made.status == "requested"
    with pytest.raises(InvalidState) as caught:
        users("hank").handover.check_out(made.id)
    assert state_of(caught.value) == ("handover.state", "requested")
    users("hank").bookings.decline(made.id)
    with pytest.raises(InvalidState) as caught:
        users("hank").handover.check_out(made.id)
    assert state_of(caught.value) == ("handover.state", "declined")


def test_check_out_twice_or_after_return_is_refused(users: Users, lab: Lab) -> None:
    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    hank = users("hank")
    hank.handover.check_out(made.id)
    with pytest.raises(InvalidState) as caught:
        hank.handover.check_out(made.id)
    assert state_of(caught.value) == ("handover.state", "checked_out")
    hank.handover.return_(made.id)
    with pytest.raises(InvalidState) as caught:
        hank.handover.check_out(made.id)
    assert state_of(caught.value) == ("handover.state", "returned")
    with pytest.raises(InvalidState) as caught:
        hank.handover.return_(made.id)
    assert state_of(caught.value) == ("handover.state", "returned")


def test_a_return_needs_a_check_out(users: Users, lab: Lab) -> None:
    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    with pytest.raises(InvalidState) as caught:
        users("hank").handover.return_(made.id)
    assert state_of(caught.value) == ("handover.state", "not_checked_out")


def test_a_check_out_more_than_a_day_ahead_is_refused(users: Users, lab: Lab) -> None:
    made = loan(users("mia"), lab, NOW + hours(24) + timedelta(minutes=1), NOW + hours(30))
    with pytest.raises(InvalidState) as caught:
        users("hank").handover.check_out(made.id)
    assert caught.value.code == "handover.too_early"
    ok = loan(users("mia"), lab, NOW + hours(24), NOW + hours(30))
    assert users("hank").handover.check_out(ok.id).checked_out_by == "hank"


def test_a_stale_version_is_refused(users: Users, lab: Lab) -> None:
    from open_scheduler.errors import Stale

    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    with pytest.raises(Stale):
        users("hank").handover.check_out(made.id, expected_version=made.version + 1)


# --- who may (decisions 5, 6, 34) -----------------------------------------------------------------------------------


def test_staff_needs_the_permission(users: Users, lab: Lab) -> None:
    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    for name in ("mia", "max"):
        with pytest.raises(Forbidden):
            users(name).handover.check_out(made.id)


def test_self_lets_the_person_it_is_for_and_not_a_colleague(users: Users, lab: Lab) -> None:
    made = book(users("mia"), lab.desk, NOW + hours(1), NOW + hours(8), lab.scope)
    with pytest.raises(Forbidden):
        users("max").handover.check_out(made.id)
    assert users("mia").handover.check_out(made.id).checked_out_by == "mia"
    assert users("mia").handover.return_(made.id).returned_by == "mia"


def test_self_isnt_own_when_a_resource_is_someone_else(users: Users, lab: Lab) -> None:
    """`own` (M3 §2.3): Max's booking of Mia's row isn't Max's own, so `self` doesn't let him hand it over."""
    made = book(users("alice"), lab.desk, NOW + hours(1), NOW + hours(8), lab.mia_row, booked_for="max")
    with pytest.raises(Forbidden):
        users("max").handover.check_out(made.id)


def test_the_host_has_the_last_word(users: Users, lab: Lab, hooks: Hooks) -> None:
    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    hooks.refused.add("hank")
    with pytest.raises(Forbidden):
        users("hank").handover.check_out(made.id)


def test_the_presets_hold_the_permission() -> None:
    assert "booking.handover" in PRESETS["approver"]
    assert "booking.handover" in PRESETS["admin"]
    assert "booking.handover" not in PRESETS["member"]


def test_an_old_approver_role_catches_up(users: Users, lab: Lab, db: Database) -> None:
    """Decision 34: a role made before part D gets booking.handover at the presets' catch-up (M4 §5.2)."""
    from sqlalchemy import update

    from open_scheduler.storage.models import Role

    role = lab.presets["approver"]
    old = [p for p in role.permissions if p != "booking.handover"]
    with db.session("acme") as session:
        session.execute(update(Role).where(Role.id == role.id).values(permissions=old, preset_permissions=old))
        session.commit()
    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    with pytest.raises(Forbidden):
        users("hank").handover.check_out(made.id)
    users("alice").roles.presets()
    assert users("hank").handover.check_out(made.id).checked_out_by == "hank"


# --- returning early (decisions 8–10) --------------------------------------------------------------------------------


def test_release_ends_the_booking_at_the_return_on_its_grid(users: Users, lab: Lab, clock: Clock) -> None:
    made = book(users("mia"), lab.quarter, NOW, NOW + hours(8), alloc(lab.laptops, 1))
    hank = users("hank")
    hank.handover.check_out(made.id)
    clock.now = NOW + hours(2) + timedelta(minutes=7)
    back = hank.handover.return_(made.id, release=True)
    assert back.end == NOW + hours(2) + timedelta(minutes=15)
    assert back.returned_at == clock.now


def test_release_on_a_day_type_rounds_to_the_next_local_midnight(users: Users, lab: Lab, clock: Clock) -> None:
    start = datetime(2027, 2, 28, 23, tzinfo=UTC)  # Monday 1 March, 00:00 in Berlin
    made = book(users("mia"), lab.daily, start, start + timedelta(days=5), alloc(lab.laptops, 1))
    users("hank").handover.check_out(made.id)
    clock.now = datetime(2027, 3, 2, 14, tzinfo=UTC)  # Tuesday afternoon
    back = users("hank").handover.return_(made.id, release=True)
    assert back.end == datetime(2027, 3, 2, 23, tzinfo=UTC)  # Wednesday 00:00 in Berlin


def test_release_before_the_start_keeps_one_step(users: Users, lab: Lab) -> None:
    made = book(users("mia"), lab.quarter, NOW + hours(3), NOW + hours(8), alloc(lab.laptops, 1))
    users("hank").handover.check_out(made.id)
    back = users("hank").handover.return_(made.id, release=True)
    assert back.end == NOW + hours(3) + timedelta(minutes=15)


def test_release_never_lengthens_an_off_grid_end(users: Users, lab: Lab, clock: Clock) -> None:
    made = loan(users("mia"), lab, NOW, NOW + hours(2) + timedelta(minutes=10))  # `any` grid
    users("hank").handover.check_out(made.id)
    clock.now = NOW + hours(1)
    assert users("hank").handover.return_(made.id, release=True).end == NOW + hours(1)


def test_release_after_the_end_is_ignored(users: Users, lab: Lab, clock: Clock) -> None:
    made = loan(users("mia"), lab, NOW, NOW + hours(2))
    users("hank").handover.check_out(made.id)
    clock.now = NOW + hours(3)
    assert users("hank").handover.return_(made.id, release=True).end == NOW + hours(2)


def test_release_skips_the_rules_and_approval(users: Users, lab: Lab, clock: Clock) -> None:
    from pydantic import TypeAdapter

    from open_scheduler.schemas import BookingTypePatch, RuleIn

    alice = users("alice")
    rules = [TypeAdapter(RuleIn).validate_python({"kind": "duration", "min": "PT4H"})]
    alice.booking_types.update(lab.staffed.id, BookingTypePatch(rules=rules, approval="required"))
    made = loan(users("mia"), lab, NOW, NOW + hours(6))
    users("hank").bookings.approve(made.id)
    users("hank").handover.check_out(made.id)
    clock.now = NOW + hours(1)
    back = users("hank").handover.return_(made.id, release=True)
    assert (back.end, back.status) == (NOW + hours(1), "confirmed")


def test_release_gives_quota_back(users: Users, lab: Lab, clock: Clock) -> None:
    alice = users("alice")
    quota = alice.quotas.create(
        QuotaIn(
            workspace_id=lab.ws.id,
            name="Laptop days",
            booking_type_ids=[lab.daily.id],
            unit="days",
            per="user",
            period="year",
            allowance=Decimal(10),
        )
    )
    start = datetime(2027, 2, 28, 23, tzinfo=UTC)
    made = book(users("mia"), lab.daily, start, start + timedelta(days=4), alloc(lab.laptops, 1))
    users("hank").handover.check_out(made.id)
    clock.now = datetime(2027, 3, 2, 10, tzinfo=UTC)
    users("hank").handover.return_(made.id, release=True)
    [balance] = alice.quotas.balances(quota.id, subjects=["mia"], day=clock.now.date()).items
    assert balance.used + balance.requested == 2  # Monday and Tuesday, not four days


def test_a_released_occurrence_stays_in_its_series(users: Users, lab: Lab, clock: Clock) -> None:
    from open_scheduler.schemas import SeriesIn

    from .build import alloc

    made = users("mia").series.create(
        SeriesIn(
            booking_type_id=lab.staffed.id,
            rule="FREQ=DAILY;COUNT=3",
            time_zone="Europe/Berlin",
            start=NOW,
            end=NOW + hours(4),
            resources=[alloc(lab.laptops, 1)],
        )
    )
    first = made.bookings[0]
    users("hank").handover.check_out(first.id)
    clock.now = NOW + hours(1)
    back = users("hank").handover.return_(first.id, release=True)
    assert (back.series_id, back.recurrence_id) == (first.series_id, first.recurrence_id)


# --- reads and events ------------------------------------------------------------------------------------------------


def test_the_timeline_offers_the_actions(users: Users, lab: Lab) -> None:
    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    window = (NOW - hours(24), NOW + hours(48))

    def actions(name: str) -> list[str]:
        timeline = users(name).timeline(lab.ws.id, start=window[0], end=window[1])
        return list(timeline.allowed[made.id])

    assert "check_out" in actions("hank") and "return" not in actions("hank")
    assert "check_out" not in actions("mia")
    users("hank").handover.check_out(made.id)
    assert "return" in actions("hank") and "check_out" not in actions("hank")


def test_a_loan_thats_out_isnt_offered_to_cancel_or_delete(users: Users, lab: Lab) -> None:
    """Deferred finding 331: the server refuses both with 409 `booking.checked_out` until it's back."""
    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    window = (NOW - hours(24), NOW + hours(48))

    def actions() -> list[str]:
        return list(users("alice").timeline(lab.ws.id, start=window[0], end=window[1]).allowed[made.id])

    assert {"cancel", "delete"} <= set(actions())
    users("hank").handover.check_out(made.id)
    assert not {"cancel", "delete"} & set(actions())
    users("hank").handover.return_(made.id)
    assert {"cancel", "delete"} <= set(actions())


def test_a_loan_thats_out_keeps_its_resources_in_any_order(users: Users, lab: Lab) -> None:
    """Deferred finding 334: a client that sends them in another order (when only extending it) isn't refused."""
    made = book(users("mia"), lab.staffed, NOW + hours(1), NOW + hours(8), alloc(lab.laptops, 1), alloc(lab.scope, 1))
    users("hank").handover.check_out(made.id)
    turned = [alloc(lab.scope, 1), alloc(lab.laptops, 1)]
    later = users("mia").bookings.update(made.id, BookingPatch(resources=turned, end=NOW + hours(9)))
    assert later.end == NOW + hours(9)
    with pytest.raises(InvalidState):
        users("mia").bookings.update(made.id, BookingPatch(resources=[alloc(lab.laptops, 1)]))


def test_check_out_is_offered_ahead_of_the_day_the_route_allows_it(users: Users, lab: Lab) -> None:
    """Final review I5: `allowed` doesn't age with the clock; a page open since yesterday still has "Check out". The
    client offers it within a day of the start by its own clock, and the route still answers `handover.too_early`."""
    made = loan(users("mia"), lab, NOW + timedelta(days=3), NOW + timedelta(days=3, hours=8))
    timeline = users("hank").timeline(lab.ws.id, start=NOW, end=NOW + timedelta(days=5))
    assert "check_out" in timeline.allowed[made.id]


def test_include_users_names_the_handlers(users: Users, lab: Lab) -> None:
    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    users("hank").handover.check_out(made.id)
    page = users("hank").bookings.list(lab.ws.id, start=NOW - hours(24), end=NOW + hours(24), include={"users"})
    assert "hank" in {u.id for u in page.users or []}


def test_a_loan_due_days_ago_shows_in_todays_timeline_and_the_overdue_list(
    users: Users, lab: Lab, clock: Clock
) -> None:
    """Decision 17a: the tail of a loan due ten days ago reaches today's view, and `overdue` finds it windowless."""
    made = loan(users("mia"), lab, NOW - timedelta(days=11), NOW - timedelta(days=10))
    users("hank").handover.check_out(made.id, at=NOW - timedelta(days=11))
    on_time = loan(users("mia"), lab, NOW - timedelta(days=11), NOW - timedelta(days=10))
    users("hank").handover.check_out(on_time.id, at=NOW - timedelta(days=11))
    users("hank").handover.return_(on_time.id, at=NOW - timedelta(days=10))
    today = users("hank").timeline(lab.ws.id, start=NOW - hours(9), end=NOW + hours(15))
    assert [(b.id, b.overdue) for b in today.bookings] == [(made.id, True)]
    page = users("hank").bookings.list(lab.ws.id, overdue=True)
    assert [b.id for b in page.items] == [made.id]
    assert users("hank").bookings.get(made.id).overdue is True
    # a window wholly in the future shows no tail: it isn't late there yet
    ahead = users("hank").timeline(lab.ws.id, start=NOW + hours(24), end=NOW + hours(48))
    assert ahead.bookings == []


def test_a_private_loan_past_due_leaves_no_trace(users: Users, lab: Lab, db: Database) -> None:
    """Decision 19: a colleague who sees the private type only as busy gets no block for a loan before the window."""
    from open_scheduler.schemas import BookingTypePatch

    users("alice").booking_types.update(lab.staffed.id, BookingTypePatch(privacy="private"))
    made = loan(users("mia"), lab, NOW - timedelta(days=3), NOW - timedelta(days=2))
    users("alice").handover.check_out(made.id, at=NOW - timedelta(days=3))
    mine = users("mia").timeline(lab.ws.id, start=NOW - hours(9), end=NOW + hours(15))
    assert [b.id for b in mine.bookings] == [made.id]  # Mia's own: her tail shows
    today = users("max").timeline(lab.ws.id, start=NOW - hours(9), end=NOW + hours(15))
    assert today.bookings == [] and today.private_bookings == []


def test_the_events_carry_before_and_after(users: Users, lab: Lab, db: Database) -> None:
    from open_scheduler.storage.models import Event

    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    seq = last_seq(db)
    users("hank").handover.check_out(made.id)
    with db.session("acme") as session:
        [event] = session.scalars(select(Event).where(Event.seq > seq)).all()
        assert event.type == "booking.checked_out"
        assert (event.data["checked_out_by"], event.data["overdue"]) == ("hank", False)
        assert event.changes is not None and set(event.changes) == {"checked_out_at", "checked_out_by"}


def test_two_returns_from_the_same_read_record_one(users: Users, lab: Lab, db: Database) -> None:
    """Two people return the same loan from the page they both have open (final review I9): the second is told the
    booking changed, and the log holds one return."""
    from open_scheduler.errors import Stale
    from open_scheduler.storage.models import Event

    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    out = users("hank").handover.check_out(made.id)
    seq = last_seq(db)
    users("hank").handover.return_(made.id, expected_version=out.version)
    with pytest.raises(Stale):
        users("alice").handover.return_(made.id, expected_version=out.version)
    with db.session("acme") as session:
        types = [event.type for event in session.scalars(select(Event).where(Event.seq > seq)).all()]
    assert types == ["booking.returned"]


# --- the live stream (Task 3: `self` in a live op; a pre-0016 event) --------------------------------------------------


def test_a_self_borrower_keeps_return_in_a_live_update(users: Users, lab: Lab, db: Database) -> None:
    from open_scheduler.schemas import LiveBookingOp

    made = book(users("mia"), lab.desk, NOW + hours(1), NOW + hours(8), lab.scope)
    mia = users("mia")
    viewer = mia.live.open(lab.ws.id)
    seq = last_seq(db)
    mia.handover.check_out(made.id)
    ops = [op for _, change in mia.live.changes(viewer, seq).items if isinstance(change, list) for op in change]
    [shown] = [op for op in ops if isinstance(op, LiveBookingOp)]
    assert shown.booking.checked_out_by == "mia" and "return" in shown.allowed


def test_an_event_logged_before_0016_still_replays(users: Users, lab: Lab, db: Database) -> None:
    from sqlalchemy import update

    from open_scheduler.schemas import LiveBookingOp
    from open_scheduler.storage.models import Event

    seq = last_seq(db)
    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    new = ("handover", "checked_out_at", "checked_out_by", "returned_at", "returned_by", "overdue")
    with db.session("acme") as session:
        [event] = session.scalars(select(Event).where(Event.seq > seq)).all()
        data = {k: v for k, v in event.data.items() if k not in new}
        facts = {
            side: {k: v for k, v in known.items() if k != "handover"} for side, known in event.facts.items() if known
        }
        session.execute(update(Event).where(Event.id == event.id).values(data=data, facts=facts))
        session.commit()
    hank = users("hank")
    batch = hank.live.changes(hank.live.open(lab.ws.id), seq)
    ops = [op for _, change in batch.items if isinstance(change, list) for op in change]
    [shown] = [op for op in ops if isinstance(op, LiveBookingOp)]
    assert (shown.booking.id, shown.booking.handover) == (made.id, "none")
