"""Swap in a person (M10 spec §7.1): an open role's allocations, all of them or those in a period, move to a real person
in one write, as the caller, with the checks of a move. The period starts today in the plan's zone unless `from` says
otherwise, as the web's swap does: what ended before it stays with the role, untouched and unlisted.

- An allocation inside the period moves: the person takes the role's place in its resources, with the role's amount.
- One crossing the period's edges is split there: the role keeps the parts outside, and the part inside becomes a new
  allocation of the person, of the same project, amount, tentativeness, note and fields.
- One in a series moves with its series when every occurrence that hasn't started lies in the period: a series' change
  moves those, and the series' pattern, to the person. Otherwise it's left and listed (`series_outside`). An occurrence
  that has started stays with the role, as a series' change leaves it (M2 spec §7.4), and is listed (`started`).
- One the person is on already is left and listed (`already_on`).
- One of an archived project is left and listed (`archived`): the swap never refuses for it, whether it would move
  whole (which the core allows) or be split (which it refuses, as booking an archived type anew).

Only allocations to the plan's projects move. A refusal of any of them answers the core's problem, and nothing moves.
The write takes the plan's lock first (`planner_check`), so two swaps take turns: the second finds what the first left.
It then locks every row it changes in the core's order (series, bookings, what the quotas count, quotas, resources), so
the core's calls that follow, one after another, wait for nobody's lock while holding their own; each passes the
version read with the list, so a change made meanwhile refuses the swap (409 `products.swap_stale`)."""

import json
import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Final, Literal

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import InstrumentedAttribute, selectinload
from sqlalchemy.orm import Session as OrmSession

from open_scheduler.engine import ACTIVE_STATUSES
from open_scheduler.engine.fields import Issue
from open_scheduler.engine.localtime import at, local_date
from open_scheduler.errors import SchedulerError, Stale, ValidationFailed
from open_scheduler.plugins import Session
from open_scheduler.schemas import (
    AllocationIn,
    BookingIn,
    BookingPatch,
    BookingWrite,
    ResourceOut,
    SeriesPatch,
    WarningOut,
)
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import (
    Booking,
    BookingResource,
    BookingSeries,
    BookingType,
    Quota,
    Resource,
    WorkspaceNode,
)

from ..directory import directory
from ..models import FormerRow
from ..people import NotAPerson, person_of
from .access import PROJECT_KIND, PlanningContext, planner_check
from .roles import NotARole, role_type

__all__ = ["SwapIn", "SwapLeftOut", "SwapOut", "SwapSplitOut", "SwapStale", "swap_in", "swap_routes"]

_ACTIVE: Final = [status.value for status in ACTIVE_STATUSES]

LeftReason = Literal["series_outside", "started", "already_on", "archived"]


class SwapStale(SchedulerError):
    """An allocation of the role changed while the swap ran; nothing moved."""

    status = 409
    default_code = "products.swap_stale"


class SwapIn(BaseModel):
    """`from` and `to`: days of the plan's zone, `to` not included. `from` left out: today, as the web's swap starts
    it; `to` left out: open at the end, so with neither it's every allocation of the role from today on. `to` must
    come after `from` (today, when `from` is left out). `dry_run`: every check runs and nothing changes."""

    model_config = ConfigDict(extra="forbid")

    person_id: uuid.UUID
    start: date | None = Field(default=None, alias="from")
    end: date | None = Field(default=None, alias="to")
    dry_run: bool = False


class SwapSplitOut(BaseModel):
    """An allocation of the role that crossed the period's edges and keeps the part before (or after) it. `new_ids`:
    the person's new allocation for the part inside, then, when it crossed both edges, the role's for the part
    after."""

    booking_id: uuid.UUID
    new_ids: list[uuid.UUID]


class SwapLeftOut(BaseModel):
    """An allocation left with the role: `series_outside`, its series has occurrences ahead outside the period;
    `started`, an occurrence of a series that has started; `already_on`, the person is on it already; `archived`, its
    project is archived."""

    booking_id: uuid.UUID
    reason: LeftReason


class SwapOut(BaseModel):
    """`moved`: the allocations the person took over; `split`: those cut at the period's edges; `left`: those left
    with the role; `warnings`: what the core's checks found, each once."""

    moved: list[uuid.UUID]
    split: list[SwapSplitOut]
    left: list[SwapLeftOut]
    warnings: list[WarningOut]


def swap_routes(found: APIRouter) -> None:
    @found.post("/planning/roles/{role_id}/swap")
    def post_swap(session: Session, role_id: uuid.UUID, body: SwapIn) -> SwapOut:
        """Swap a person into an open role: its allocations to the plan's projects, all or those in a period, move to
        the person in one write, as the caller (a planner), each with the checks of a move; a refusal of any answers
        the core's problem and nothing moves. An allocation of an archived project stays with the role, listed. 404
        `products.not_a_role` for anything but an open role of the plan; 422 `products.not_a_person` at `person_id`
        for anything but a current person of the plan; 422 `value.invalid` at `to` when it doesn't come after
        `from` (today, when left out); 409 `products.swap_stale` when an allocation changed meanwhile."""
        return swap_in(session, role_id, body)


def swap_in(session: SchedulerSession, role_id: uuid.UUID, body: SwapIn) -> SwapOut:
    with session.write(dry_run=body.dry_run) as s:
        context = planner_check(session)
        tz = context.zone
        start = local_date(session.now(), tz) if body.start is None else body.start
        if body.end is not None and body.end <= start:
            raise ValidationFailed([Issue("value.invalid", ("to",), {"reason": "not_after_from"})])
        _role(session, s, context, role_id)
        person = _person(session, s, context, body.person_id)
        period = _Period(at(start, 0, tz), None if body.end is None else at(body.end, 0, tz))
        try:
            return _Swap(session, s, context, role_id, person, period).run()
        except Stale as error:
            raise SwapStale("an allocation of the open role changed meanwhile; nothing moved") from error


@dataclass(frozen=True)
class _Period:
    """From `start` (always given: today unless `from` says otherwise) to `end`, open when None."""

    start: datetime
    end: datetime | None

    def meets(self, start: datetime, end: datetime) -> bool:
        return (self.end is None or start < self.end) and end > self.start

    def holds(self, start: datetime, end: datetime) -> bool:
        return start >= self.start and (self.end is None or end <= self.end)


@dataclass
class _Swap:
    session: SchedulerSession
    s: OrmSession
    context: PlanningContext
    role_id: uuid.UUID
    person: ResourceOut
    period: _Period
    moved: list[uuid.UUID] = field(default_factory=list[uuid.UUID])
    split: list[SwapSplitOut] = field(default_factory=list[SwapSplitOut])
    left: list[SwapLeftOut] = field(default_factory=list[SwapLeftOut])
    warnings: dict[str, WarningOut] = field(default_factory=dict[str, WarningOut])
    occurrences: dict[uuid.UUID, list[Booking]] = field(default_factory=dict[uuid.UUID, list[Booking]])
    versions: dict[uuid.UUID, int] = field(default_factory=dict[uuid.UUID, int])
    """The bookings' and the series' versions as the list read them, which every write passes."""
    archived: set[uuid.UUID] = field(default_factory=set[uuid.UUID])
    """The archived projects among the allocations' booking types."""

    def run(self) -> SwapOut:
        found = self._lock_and_read()
        series: dict[uuid.UUID, list[Booking]] = {}
        alone: list[Booking] = []
        for booking in found:
            if booking.booking_type_id in self.archived:
                self._leave(booking, "archived")
            elif booking.series_id is not None:
                series.setdefault(booking.series_id, []).append(booking)
            else:
                alone.append(booking)
        for series_id in sorted(series):
            self._series(series_id, series[series_id])
        for booking in alone:
            self._alone(booking)
        return SwapOut(moved=self.moved, split=self.split, left=self.left, warnings=list(self.warnings.values()))

    # --- reading and locking ------------------------------------------------------------------------------------

    def _candidates(self) -> list[uuid.UUID]:
        """The role's active allocations to the plan's projects that meet the period."""
        statement = (
            select(Booking.id)
            .join(BookingResource, BookingResource.booking_id == Booking.id)
            .join(BookingType, BookingType.id == Booking.booking_type_id)
            .where(
                BookingResource.resource_id == self.role_id,
                Booking.workspace_id == self.context.workspace_id,
                BookingType.kind == PROJECT_KIND,
                BookingType.prototype.is_(False),
                Booking.status.in_(_ACTIVE),
                Booking.end_at > self.period.start,
            )
        )
        if self.period.end is not None:
            statement = statement.where(Booking.start_at < self.period.end)
        return list(dict.fromkeys(self.s.scalars(statement)))

    def _lock_and_read(self) -> list[Booking]:
        """The role's allocations to move, in id order, locked with every row their moves lock, and read again with
        their series, keeping each one's version and which of their projects are archived."""
        s = self.s
        ids = self._candidates()
        if not ids:
            return []
        series_ids = {id for id in s.scalars(select(Booking.series_id).where(Booking.id.in_(ids))) if id is not None}
        others: list[uuid.UUID] = []
        if series_ids:
            statement = select(Booking.id).where(Booking.series_id.in_(series_ids), Booking.status.in_(_ACTIVE))
            others = list(s.scalars(statement))
        _lock(s, BookingSeries.id, series_ids, key_share=True)
        _lock(s, Booking.id, [*ids, *others], key_share=True)
        fresh = (
            select(Booking)
            .where(Booking.id.in_([*ids, *others]))
            .options(selectinload(Booking.allocations))
            .execution_options(populate_existing=True)
        )
        rows = {b.id: b for b in s.scalars(fresh)}
        read = (
            select(BookingSeries)
            .where(BookingSeries.id.in_(series_ids))
            .options(selectinload(BookingSeries.allocations))
            .execution_options(populate_existing=True)
        )
        self.versions = {
            **{b.id: b.version for b in rows.values()},
            **{found.id: found.version for found in s.scalars(read)},
        }
        type_ids = {b.booking_type_id for b in rows.values()}
        archived = select(BookingType.id).where(BookingType.id.in_(type_ids), BookingType.archived.is_(True))
        self.archived = set(s.scalars(archived))
        types = {str(id) for id in type_ids}
        self.session.quotas.hold_counting(self.context.workspace_id, exclusive=False)
        quotas = s.scalars(select(Quota).where(Quota.workspace_id == self.context.workspace_id))
        _lock(
            s, Quota.id, [q.id for q in quotas if not q.prototype and types & set(q.counted_type_ids)], key_share=False
        )
        held = {self.role_id, self.person.id, *(a.resource_id for b in rows.values() for a in b.allocations)}
        _lock(s, Resource.id, held, key_share=False)
        for booking in rows.values():
            if booking.series_id is not None and booking.status in _ACTIVE:
                self.occurrences.setdefault(booking.series_id, []).append(booking)
        return sorted(
            (
                rows[id]
                for id in ids
                if id in rows
                and rows[id].status in _ACTIVE
                and self.role_id in _holders(rows[id])
                and self.period.meets(rows[id].start_at, rows[id].end_at)
            ),
            key=lambda booking: booking.id,
        )

    # --- the moves ----------------------------------------------------------------------------------------------

    def _alone(self, booking: Booking) -> None:
        if self.person.id in _holders(booking):
            self._leave(booking, "already_on")
        elif self.period.holds(booking.start_at, booking.end_at):
            self._move(booking)
        else:
            self._split(booking)

    def _leave(self, booking: Booking, reason: LeftReason) -> None:
        self.left.append(SwapLeftOut(booking_id=booking.id, reason=reason))

    def _swapped(self, allocations: Iterable[tuple[uuid.UUID, object]]) -> list[AllocationIn]:
        """The allocations with the person in the role's place, each keeping its amount (none: the whole capacity)."""
        return [
            AllocationIn.model_validate(
                {"resource_id": self.person.id if resource == self.role_id else resource, "amount": amount}
            )
            for resource, amount in allocations
        ]

    def _for_person(self, allocations: Sequence[AllocationIn]) -> dict[str, str]:
        """Whom a moved allocation is for: the person's account when the person is its only resource with one, as a
        new allocation of theirs would be; otherwise as the core keeps it."""
        ids = [a.resource_id for a in allocations]
        rows = self.s.execute(select(Resource.id, Resource.user_id).where(Resource.id.in_(ids)))
        found: dict[uuid.UUID, str | None] = {id: user for id, user in rows}
        users = list(dict.fromkeys(user for id in ids if (user := found.get(id)) is not None))
        return {"booked_for": users[0]} if users == [self.person.user_id] else {}

    def _move(self, booking: Booking) -> None:
        resources = self._swapped((a.resource_id, a.amount) for a in booking.allocations)
        patch = BookingPatch.model_validate({"resources": resources, **self._for_person(resources)})
        self._heard(self.session.bookings.update(booking.id, patch, expected_version=self.versions[booking.id]))
        self.moved.append(booking.id)

    def _split(self, booking: Booking) -> None:
        """The role keeps the parts outside the period; the person gets the part inside as a new allocation. What the
        booking was is read first: the core's update reads the row again into the same object."""
        shown = self.session.bookings.get(booking.id)  # what the caller sees of it is what the copies keep
        first, last, booked_for = booking.start_at, booking.end_at, booking.booked_for
        version = self.versions[booking.id]
        held = [(a.resource_id, a.amount) for a in booking.allocations]
        start, end = self.period.start, self.period.end
        copied = {
            "booking_type_id": booking.booking_type_id,
            "fields": shown.fields,
            "description": shown.description,
            "metadata": shown.metadata,
            "tentative": booking.tentative,
        }
        role_after: uuid.UUID | None = None
        if first < start:
            self._heard(self.session.bookings.update(booking.id, BookingPatch(end=start), expected_version=version))
            if end is not None and last > end:
                kept = [AllocationIn.model_validate({"resource_id": r, "amount": a}) for r, a in held]
                rest = {**copied, "start": end, "end": last, "resources": kept, "booked_for": booked_for}
                made = self.session.bookings.create(BookingIn.model_validate(rest))
                self._heard(made)
                role_after = made.id
        else:  # it starts inside, so it crosses the end
            assert end is not None
            self._heard(self.session.bookings.update(booking.id, BookingPatch(start=end), expected_version=version))
        inside = {
            **copied,
            "start": max(first, start),
            "end": last if end is None else min(last, end),
            "resources": self._swapped(held),
        }
        made = self.session.bookings.create(BookingIn.model_validate(inside))
        self._heard(made)
        self.split.append(SwapSplitOut(booking_id=booking.id, new_ids=[made.id, *([role_after] if role_after else [])]))

    def _series(self, series_id: uuid.UUID, found: list[Booking]) -> None:
        """Move the series when every occurrence that hasn't started lies in the period; else leave those found.
        Started ones always stay with the role. When the series' pattern, or an occurrence ahead, doesn't hold the role
        or is of an archived project (occurrences changed on their own), a series' change would move what isn't the
        role's to move: those found then move one by one, as allocations of their own."""
        now = self.session.now()
        upcoming = [b for b in found if not _started(b, now)]
        for booking in found:
            if _started(booking, now):
                self._leave(booking, "started")
        if not upcoming:
            return
        series = self.s.get(BookingSeries, series_id)
        assert series is not None  # its occurrences point at it
        template = [(a.resource_id, a.amount) for a in series.allocations]
        if self.person.id in {r for r, _ in template} or any(self.person.id in _holders(b) for b in upcoming):
            for booking in upcoming:
                self._leave(booking, "already_on")
            return
        ahead = [b for b in self.occurrences.get(series_id, []) if not _started(b, now)]
        apart = any(self.role_id not in _holders(b) or b.booking_type_id in self.archived for b in ahead)
        if self.role_id not in {r for r, _ in template} or apart:
            for booking in upcoming:
                self._alone(booking)
            return
        if not all(self.period.holds(b.start_at, b.end_at) for b in ahead):
            for booking in upcoming:
                self._leave(booking, "series_outside")
            return
        resources = self._swapped(template)
        patch = SeriesPatch.model_validate({"resources": resources, **self._for_person(resources)})
        written = self.session.series.update(series_id, patch, expected_version=self.versions[series_id])
        for booking in written.bookings:
            self._heard(booking)
        self.moved.extend(b.id for b in sorted(ahead, key=lambda b: b.id))

    def _heard(self, written: BookingWrite) -> None:
        for warning in written.warnings:
            key = json.dumps([warning.code, warning.params, warning.overridden], sort_keys=True, default=str)
            self.warnings.setdefault(key, warning)


def _holders(booking: Booking) -> set[uuid.UUID]:
    return {a.resource_id for a in booking.allocations}


def _started(booking: Booking, now: datetime) -> bool:
    """As a series' change counts it (M2 spec §7.4): started, or handed over."""
    return booking.start_at <= now or booking.checked_out_at is not None


def _lock(
    s: OrmSession, column: InstrumentedAttribute[uuid.UUID], ids: Iterable[uuid.UUID], *, key_share: bool
) -> None:
    """Lock the rows in id order (PostgreSQL; SQLite's write already holds its lock): series and bookings `FOR NO KEY
    UPDATE`, as the core locks them, quotas and resources `FOR UPDATE`."""
    wanted = sorted(set(ids))
    if wanted:
        s.execute(select(column).where(column.in_(wanted)).order_by(column).with_for_update(key_share=key_share)).all()


def _role(session: SchedulerSession, s: OrmSession, context: PlanningContext, role_id: uuid.UUID) -> None:
    """404 `products.not_a_role` for anything but a resource of the Role type in the plan's tree."""
    found = s.get(Resource, role_id)
    if found is None or found.resource_type_id != role_type(session).id or not _placed(s, context, role_id):
        raise NotARole("there's no such open role in the plan")


def _person(session: SchedulerSession, s: OrmSession, context: PlanningContext, person_id: uuid.UUID) -> ResourceOut:
    """The person, as the caller reads them; 422 `products.not_a_person` at `person_id` for anything but a current
    person of the plan: of People's person type, in its tree, not anonymized, and active today."""
    refused = ValidationFailed([Issue("products.not_a_person", ("person_id",))])
    try:
        person = person_of(session, directory(s), person_id)
    except NotAPerson:
        raise refused from None
    former = s.scalars(select(FormerRow.id).where(FormerRow.resource_id == person_id)).first()
    today = local_date(session.now(), context.zone)
    with session.as_plugin():  # their last day is private (M10 spec §4.1): a planner reads it as null
        until = session.resources.get(person_id).active_until
    ended = until is not None and until < today
    if former is not None or ended or not _placed(s, context, person_id):
        raise refused
    return person


def _placed(s: OrmSession, context: PlanningContext, resource_id: uuid.UUID) -> bool:
    statement = select(WorkspaceNode.id).where(
        WorkspaceNode.workspace_id == context.workspace_id, WorkspaceNode.resource_id == resource_id
    )
    return s.scalars(statement).first() is not None
