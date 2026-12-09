"""Approval in stages (M8 spec §3.1; part B plan, Task 2): a request moves through its type's stages, each step in the
history and the event log; a changed request starts again; a type's changed stages move its requests; a type without
stages is M2's approval. Who may act is Task 3's: here the hooks allow everything, or record what's asked."""

from collections.abc import Iterator

import pytest
from pydantic import ValidationError
from sqlalchemy import select, update

from open_scheduler.engine import Blocks
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import InvalidState, ValidationFailed
from open_scheduler.schemas import (
    ApprovalStageIn,
    BookingPatch,
    BookingTypeIn,
    BookingTypeOut,
    BookingTypePatch,
    FieldApprovers,
    PermissionApprovers,
    ResourceOut,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession, bookings
from open_scheduler.storage import Database
from open_scheduler.storage.models import Booking, Event

from .build import at, book, booking_type, issue_codes, place, resource, resource_type, workspace
from .series_build import Clock, repeat, week
from .test_authorization import ALICE, Recorder

MANAGER = FieldDef(key="manager", label="Manager", type=FieldType.PRINCIPALS)
LEAD = ApprovalStageIn(key="lead", label="Team lead", approvers=FieldApprovers(field="manager"))
HR = ApprovalStageIn(key="hr", label="HR", approvers=PermissionApprovers(permission="booking.approve"))


@pytest.fixture
def hooks() -> Recorder:
    return Recorder()


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def s(db: Database, hooks: Recorder, clock: Clock) -> Iterator[SchedulerSession]:
    with Scheduler(db, hooks, clock=clock, load_entry_points=False).session("acme", ALICE) as session:
        yield session


class Team:
    def __init__(self, s: SchedulerSession) -> None:
        self.ws: WorkspaceOut = workspace(s, "Team", time_zone="Europe/Berlin")
        person = resource_type(s, "Person", field_defs=[MANAGER])
        self.bob: ResourceOut = resource(s, "Bob", type_=person, fields={"manager": [{"kind": "user", "id": "carol"}]})
        place(s, self.ws, self.bob)
        self.vacation: BookingTypeOut = booking_type(
            s, self.ws, "Vacation", blocks=Blocks.EVERYWHERE, approval="required", approval_stages=[LEAD, HR]
        )


@pytest.fixture
def team(s: SchedulerSession) -> Team:
    return Team(s)


def types_of(db: Database, after: int = 0) -> list[tuple[str, dict[str, object] | None]]:
    with db.session("acme") as session:
        rows = session.scalars(select(Event).where(Event.seq > after).order_by(Event.seq))
        return [(e.type, e.changes) for e in rows]


def last_seq(db: Database) -> int:
    with db.session("acme") as session:
        return max((e.seq for e in session.scalars(select(Event))), default=0)


# --- moving through the stages ----------------------------------------------------------------------------------


def test_a_request_goes_through_both_stages(s: SchedulerSession, team: Team, db: Database) -> None:
    made = book(s, team.vacation, at(9, 1), at(17, 1), team.bob)
    assert (made.status, made.approval_stage) == ("requested", "lead")
    seq = last_seq(db)
    first = s.bookings.approve(made.id, "fine by me")
    assert (first.status, first.approval_stage, first.version) == ("requested", "hr", made.version + 1)
    assert types_of(db, seq) == [("booking.stage_approved", {"approval_stage": "lead"})]
    seq = last_seq(db)
    done = s.bookings.approve(made.id)
    assert (done.status, done.approval_stage) == ("confirmed", None)
    assert [t for t, _ in types_of(db, seq)] == ["booking.approved"]
    history = s.bookings.history(made.id).items
    assert [(h.status, h.stage, h.comment) for h in history] == [
        ("requested", None, None),
        ("requested", "lead", "fine by me"),
        ("confirmed", "hr", None),
    ]


@pytest.mark.parametrize("stages", [1, 2])
def test_declining_ends_it_at_any_stage(s: SchedulerSession, team: Team, stages: int) -> None:
    made = book(s, team.vacation, at(9, 1), at(17, 1), team.bob)
    if stages == 2:
        s.bookings.approve(made.id)
    declined = s.bookings.decline(made.id, "no")
    assert (declined.status, declined.approval_stage) == ("declined", None)
    assert s.bookings.history(made.id).items[-1].stage == ("lead" if stages == 1 else "hr")


def test_cancelling_a_request_records_its_stage(s: SchedulerSession, team: Team) -> None:
    made = book(s, team.vacation, at(9, 1), at(17, 1), team.bob)
    s.bookings.approve(made.id)
    cancelled = s.bookings.cancel(made.id)
    assert (cancelled.status, cancelled.approval_stage) == ("cancelled", None)
    assert s.bookings.history(made.id).items[-1].stage == "hr"


def test_a_change_starts_a_request_again(s: SchedulerSession, team: Team) -> None:
    made = book(s, team.vacation, at(9, 1), at(17, 1), team.bob)
    at_hr = s.bookings.approve(made.id)
    noted = s.bookings.update(made.id, BookingPatch(description="Ski trip"))
    assert noted.approval_stage == "hr"  # nothing the approvals were about changed
    moved = s.bookings.update(made.id, BookingPatch(end=at(17, 2)))
    assert (moved.status, moved.approval_stage, at_hr.approval_stage) == ("requested", "lead", "hr")
    s.bookings.approve(made.id)
    confirmed = s.bookings.approve(made.id)
    again = s.bookings.update(made.id, BookingPatch(end=at(17, 3)))
    assert (confirmed.status, again.status, again.approval_stage) == ("confirmed", "requested", "lead")


def test_removed_stage_moves_requests_to_first(s: SchedulerSession, team: Team, db: Database) -> None:
    """Review Focus 3: requests at a stage that's gone move to the first stage, with a version and an event; those at
    a stage that stays don't move."""
    at_lead = book(s, team.vacation, at(9, 1), at(17, 1), team.bob)
    at_hr = s.bookings.approve(book(s, team.vacation, at(9, 3), at(17, 3), team.bob).id)
    hr2 = ApprovalStageIn(key="hr2", label="HR", approvers=PermissionApprovers(permission="booking.approve"))
    seq = last_seq(db)
    s.booking_types.update(team.vacation.id, BookingTypePatch(approval_stages=[hr2, LEAD]))
    moved, kept = s.bookings.get(at_hr.id), s.bookings.get(at_lead.id)
    assert (moved.approval_stage, moved.version) == ("hr2", at_hr.version + 1)
    assert (kept.approval_stage, kept.version) == ("lead", at_lead.version)
    assert [t for t, _ in types_of(db, seq)] == ["booking_type.updated", "booking.updated"]
    assert types_of(db, seq)[1][1] == {"approval_stage": "hr"}


def test_switching_stages_off_moves_requests_to_the_implicit_stage(s: SchedulerSession, team: Team) -> None:
    made = book(s, team.vacation, at(9, 1), at(17, 1), team.bob)
    s.booking_types.update(team.vacation.id, BookingTypePatch(approval_stages=[]))
    assert s.bookings.get(made.id).approval_stage == "approval"
    assert s.bookings.approve(made.id).status == "confirmed"


def test_a_type_without_stages_is_m2s_approval(s: SchedulerSession, team: Team) -> None:
    plain = booking_type(s, team.ws, "Training", approval="required")
    made = book(s, plain, at(9, 1), at(17, 1), team.bob)
    assert (made.status, made.approval_stage) == ("requested", "approval")
    done = s.bookings.approve(made.id)
    assert (done.status, done.approval_stage) == ("confirmed", None)
    assert [h.stage for h in s.bookings.history(made.id).items] == [None, "approval"]


def test_stages_are_kept_while_approval_is_off(s: SchedulerSession, team: Team) -> None:
    """Decision 8: the type keeps its stages; its bookings are confirmed while approval is off."""
    off = s.booking_types.update(team.vacation.id, BookingTypePatch(approval="none"))
    assert [stage.key for stage in off.approval_stages] == ["lead", "hr"]
    made = book(s, team.vacation, at(9, 1), at(17, 1), team.bob)
    assert (made.status, made.approval_stage) == ("confirmed", None)


def test_confirming_directly_asks_every_stage(s: SchedulerSession, team: Team, hooks: Recorder) -> None:
    hooks.checks.clear()
    book(s, team.vacation, at(9, 1), at(17, 1), team.bob, status="confirmed")
    asked = [c.target.approval_stage for c in hooks.checks if c.action == "booking.approve"]  # type: ignore[union-attr]
    assert asked == ["lead", "hr"]


# --- the lock decides (decision 18) -----------------------------------------------------------------------------


def test_racing_approves_dont_skip_a_stage(
    s: SchedulerSession, team: Team, hooks: Recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Review Focus 5: an approve authorized at `lead` that finds the request at `hr` once it holds the lock asks
    again about `hr`, and a refusal there is 409 `booking.stale_stage`, with nothing changed."""
    made = book(s, team.vacation, at(9, 1), at(17, 1), team.bob)
    original = bookings.Bookings._lock_and_reread  # pyright: ignore[reportPrivateUsage]

    def raced(self: bookings.Bookings, session: object, booking: Booking, *args: object, **kw: object) -> object:
        # Another approve of the same request committed between this one's first read and its lock.
        session.execute(  # type: ignore[attr-defined]
            update(Booking).where(Booking.id == made.id).values(approval_stage="hr", version=Booking.version + 1)
        )
        return original(self, session, booking, *args, **kw)  # type: ignore[arg-type]

    monkeypatch.setattr(bookings.Bookings, "_lock_and_reread", raced)
    hooks.allow = lambda check: (
        not (check.action == "booking.approve" and getattr(check.target, "approval_stage", None) == "hr")
    )
    with pytest.raises(InvalidState) as refused:
        s.bookings.approve(made.id)
    assert refused.value.code == "booking.stale_stage"
    monkeypatch.undo()
    hooks.allow = lambda check: True
    stored = s.bookings.get(made.id)
    assert (stored.status, stored.approval_stage, stored.version) == ("requested", "lead", made.version)


def test_racing_approves_both_allowed_move_one_stage_each(
    s: SchedulerSession, team: Team, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The positive control: allowed at `hr` too, the approve that found the request at `hr` confirms it."""
    made = book(s, team.vacation, at(9, 1), at(17, 1), team.bob)
    original = bookings.Bookings._lock_and_reread  # pyright: ignore[reportPrivateUsage]

    def raced(self: bookings.Bookings, session: object, booking: Booking, *args: object, **kw: object) -> object:
        session.execute(  # type: ignore[attr-defined]
            update(Booking).where(Booking.id == made.id).values(approval_stage="hr", version=Booking.version + 1)
        )
        return original(self, session, booking, *args, **kw)  # type: ignore[arg-type]

    monkeypatch.setattr(bookings.Bookings, "_lock_and_reread", raced)
    assert s.bookings.approve(made.id).status == "confirmed"


# --- validation (decisions 9, 26) -------------------------------------------------------------------------------


def test_stage_shapes_are_checked_by_the_model() -> None:
    with pytest.raises(ValidationError):
        ApprovalStageIn(key="Lead", label="x", approvers=FieldApprovers(field="manager"))
    with pytest.raises(ValidationError):
        ApprovalStageIn(key="lead", label="", approvers=FieldApprovers(field="manager"))
    with pytest.raises(ValidationError):
        BookingTypePatch.model_validate({"approval_stages": [LEAD.model_dump()] * 6})
    with pytest.raises(ValidationError):
        ApprovalStageIn.model_validate({"key": "x", "label": "x", "approvers": {"permission": "a", "field": "b"}})


def test_stage_references_are_checked(s: SchedulerSession, team: Team) -> None:
    other = ApprovalStageIn(key="lead", label="Again", approvers=PermissionApprovers(permission="booking.approve"))
    unknown = ApprovalStageIn(key="x", label="X", approvers=PermissionApprovers(permission="nope.approve"))
    text = ApprovalStageIn(key="y", label="Y", approvers=FieldApprovers(field="room"))
    with pytest.raises(ValidationFailed) as refused:
        s.booking_types.create(
            BookingTypeIn(workspace_id=team.ws.id, name="T", approval="required", approval_stages=[LEAD, other])
        )
    assert issue_codes(refused.value) == [("value.invalid", ("approval_stages", 1, "key"))]
    with pytest.raises(ValidationFailed) as refused:
        s.booking_types.update(team.vacation.id, BookingTypePatch(approval_stages=[unknown, text]))
    assert issue_codes(refused.value) == [
        ("value.invalid", ("approval_stages", 0, "approvers", "permission")),
        ("value.invalid", ("approval_stages", 1, "approvers", "field")),
    ]


def test_stages_sent_back_as_stored_pass(s: SchedulerSession, team: Team, db: Database) -> None:
    """Decision 26: a stage whose field is gone can be sent back unchanged."""
    from open_scheduler.storage.models import ResourceType

    with db.session("acme") as session:
        session.execute(update(ResourceType).values(field_defs=[]))
        session.commit()
    stored = s.booking_types.get(team.vacation.id).approval_stages
    renamed = s.booking_types.update(team.vacation.id, BookingTypePatch(name="Leave", approval_stages=stored))
    assert renamed.approval_stages == stored


# --- series (decisions 5, 13, 22) -------------------------------------------------------------------------------


def test_series_with_an_occurrence_ahead(s: SchedulerSession, team: Team, db: Database) -> None:
    """Review Focus 4: one occurrence approved alone is ahead; approving the series moves the others, not it."""
    made = repeat(s, team.vacation, week(1), week(1, 17), team.bob, rule="FREQ=WEEKLY;COUNT=3")
    assert made.approval_stage == "lead"
    first, second, third = (b.id for b in made.bookings)
    s.bookings.approve(second)
    assert s.series.get(made.id).approval_stage == "lead"
    seq = last_seq(db)
    moved = s.series.approve(made.id)
    assert [t for t, _ in types_of(db, seq) if t.startswith("series.")] == ["series.stage_approved"]
    assert moved.approval_stage == "hr"
    assert [s.bookings.get(id).approval_stage for id in (first, second, third)] == ["hr", "hr", "hr"]
    assert [h.stage for h in s.bookings.history(second).items] == [None, "lead"]  # not moved twice
    seq = last_seq(db)
    done = s.series.approve(made.id)
    assert [t for t, _ in types_of(db, seq) if t.startswith("series.")] == ["series.approved"]
    assert done.approval_stage is None
    assert {s.bookings.get(id).status for id in (first, second, third)} == {"confirmed"}


def test_series_stage_leaves_out_started_occurrences(s: SchedulerSession, team: Team, clock: Clock) -> None:
    made = repeat(s, team.vacation, week(1), week(1, 17), team.bob, rule="FREQ=WEEKLY;COUNT=3")
    s.bookings.approve(made.bookings[1].id)
    s.bookings.approve(made.bookings[2].id)
    clock.now = week(1, 12)  # the first has started; it can't be approved with the series any more
    assert s.series.get(made.id).approval_stage == "hr"
    s.series.approve(made.id)
    assert [s.bookings.get(b.id).status for b in made.bookings] == ["requested", "confirmed", "confirmed"]


# --- the template round trip and the event log's kinds ----------------------------------------------------------


def test_a_template_keeps_the_stages(s: SchedulerSession, team: Team) -> None:
    """M4's round trip: an exported type's stages apply back as they were."""
    from open_scheduler.schemas import TemplateApplyIn

    document = s.templates.export(team.ws.id)
    vacation = next(t for t in document["booking_types"] if t["name"] == "Vacation")
    assert [stage["key"] for stage in vacation["approval_stages"]] == ["lead", "hr"]
    document["workspace"]["name"] = "Copy"
    applied = s.templates.apply(TemplateApplyIn(template=document, samples=False))
    copied = next(t for t in s.booking_types.list(applied.workspace.id).items if t.name == "Vacation")
    assert copied.approval_stages == [LEAD, HR]


@pytest.mark.parametrize("pattern", ["booking.stage_approved", "series.stage_approved"])
def test_webhooks_may_ask_for_the_new_events(s: SchedulerSession, pattern: str) -> None:
    from open_scheduler.schemas import WebhookIn

    made = s.webhooks.create(WebhookIn(url="https://hooks.example.com/stages", events=[pattern]))
    assert made.events == [pattern]
