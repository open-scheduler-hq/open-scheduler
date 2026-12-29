"""Who sees what (M3 spec §4): the one module that asks the host whether the user may see a booking (`booking.view`),
its private fields (`booking.view_private`), a resource's private fields (`resource.view_private`) and a quota
subject's numbers (`quota.view_private`), and that hides what they may not (spec §12: a read path that forgets privacy
is the risk this module answers).

A `Visibility` lives for one operation. Its answers are kept in the operation's session, by record and version, so a
booking is asked about once per operation, and again once it has changed. Reading the event log asks with each event's
facts instead of the rows as they are now (M3 spec §5.3); those answers aren't kept, since a row's user or a type's
privacy can change while a booking's version doesn't. Without hooks, everything is shown and nothing is asked.
"""

import uuid
from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from functools import partial
from typing import TypeVar

from sqlalchemy import select
from sqlalchemy.orm import selectinload

from ..engine.counted_days import Span
from ..engine.fields import FieldDef, Issue
from ..errors import Forbidden
from ..hooks import BookingFacts
from ..schemas import BookingOut, PrivateBookingOut, QuotaOut, QuotaSubject, ResourceOut, SeriesOut, UsageOut
from ..storage import OSSession
from ..storage.models import Booking, BookingSeries, BookingType
from . import access
from .context import ANSWERS_KEY, BookingTarget, Context, field_defs
from .convert import booking_out
from .private_days import PrivateDays

__all__ = ["PRIVATE_BLOCK_NAMESPACE", "SplitIds", "Visibility", "private_block", "private_block_id", "redact_fields"]

# Private blocks' ids are name-based UUIDs of the bookings' ids in this namespace (M3 spec §4.7). Never change it:
# clients keep blocks by id across loads.
PRIVATE_BLOCK_NAMESPACE = uuid.UUID("0e7b3c52-5d1f-4c4a-9f68-2b6f3e0d8a17")
_ANSWERS = ANSWERS_KEY

Shown = TypeVar("Shown", bound=BookingOut | SeriesOut)


@dataclass(frozen=True)
class SplitIds:
    """Booking ids as the user may be told them (M3 spec §4.4): `listed`, those they may view, in any workspace, in the
    order given; `private`, how many others are in the workspace asked about; `other_workspaces`, how many elsewhere."""

    listed: list[uuid.UUID]
    private: int
    other_workspaces: int


class Visibility:
    def __init__(self, ctx: Context, s: OSSession) -> None:
        self._ctx = ctx
        self._s = s
        self._answers: dict[tuple[object, ...], bool] = s.info.setdefault(_ANSWERS, {})

    def prime(self, targets: Iterable[BookingTarget]) -> None:
        """Read what checks about all these bookings need (their rows' users, their types' privacy) in one query
        each, before asking about each of them."""
        self._ctx.prime_facts(self._s, targets)

    def prime_rows(self, rows: Sequence[Booking] | Sequence[BookingSeries]) -> None:
        """`prime` from stored bookings or series, as a list reads them (their allocations are loaded with them)."""
        resource_ids = [a.resource_id for row in rows for a in row.allocations]
        self._ctx.prime_ids(self._s, resource_ids, [row.booking_type_id for row in rows])

    def booking(self, target: BookingTarget, *, facts: BookingFacts | None = None) -> bool:
        """Whether the user may see the booking, draft or series template at all (`booking.view`). `facts`: what the
        user is to it, given (an event's) instead of read from the rows."""
        return self._ask("booking.view", target, facts)

    def require(self, target: BookingTarget) -> None:
        """403 unless the user may see the booking (M3 spec §4.2: nobody acts on what they can't see)."""
        if not self.booking(target):
            raise Forbidden("booking.view is not allowed")

    def may(self, action: str, target: BookingOut | SeriesOut, *, facts: BookingFacts | None = None) -> bool:
        """Whether the user may do `action` (`booking.approve`, `booking.cancel`, …) on the booking or series as its
        endpoints check it before acting (`require_may`): they may see it, and the action is allowed on it. `facts`
        as for `booking`: an event's, for a subject that is gone (M7 spec §2.4). A series is asked about as itself,
        its template; the series endpoints also ask about each occurrence they change."""
        return self.booking(target, facts=facts) and self._ask(action, target, facts)

    def require_may(self, action: str, target: BookingOut | SeriesOut) -> None:
        """403 unless `may`: whether the user may see it, then the action; each refusal names what was refused."""
        self.require(target)
        if not self._ask(action, target):
            raise Forbidden(f"{action} is not allowed")

    def booking_fields(self, target: BookingTarget, defs: Sequence[FieldDef]) -> bool:
        """Whether the user may see the booking's private fields (`booking.view_private`), asked only when its type
        has some."""
        return self.private_fields(target, [d.key for d in defs if d.private])

    def private_fields(
        self, target: BookingTarget, keys: Collection[str], *, facts: BookingFacts | None = None
    ) -> bool:
        """Whether the user may see the booking's private fields `keys` (`booking.view_private`), asked only when
        there are some; `facts` as for `booking`."""
        return not keys or self._ask("booking.view_private", target, facts)

    def comments(self, target: BookingTarget, *, facts: BookingFacts | None = None) -> bool:
        """Whether the user may see the comments of the booking's status changes: they're involved in it, or allowed
        `booking.approve` on it (M3 spec §4.4); `facts` as for `booking`."""
        if self._ctx.hooks is None:
            return True
        known = facts if facts is not None else self._ctx.facts(self._s, target)
        return known.involved or self._ask("booking.approve", target, facts)

    def require_still_hidden(self, stored: BookingTarget, defs: Sequence[FieldDef], result: BookingTarget) -> None:
        """403 when a write would show the user private fields of the booking (or series template) that they may not
        see as stored: `booking.view_private` refused on `stored`, allowed on `result`. Making a booking theirs, by
        `booked_for` or a row of their own, mustn't reveal what privacy hides, not even in a dry run's answer (M3 spec
        §3.2, §4.2). `defs`: the stored booking's field definitions; without private ones nothing is hidden. Asked
        whatever is stored, so the refusal doesn't tell whether a value is."""
        if self.booking_fields(stored, defs) or not self.booking_fields(result, defs):
            return
        raise Forbidden("booking.view_private is not allowed")

    def written_fields(
        self,
        stored: BookingOut | SeriesOut,
        values: Mapping[str, object],
        stored_defs: Sequence[FieldDef],
        defs: Sequence[FieldDef],
        sent: Mapping[str, object] | None,
    ) -> tuple[dict[str, object] | None, list[Issue]]:
        """The `fields` a write saves, and its `field.private` issues (M3 spec §4.3). A user not allowed
        `booking.view_private` on the stored booking (asked only when its type or the new one has private fields)
        can't touch its private fields: they keep their stored `values`; sending one (`sent`, the request's fields)
        is 422 `field.private` at `fields/<key>`, whatever its value; and so is changing to a type (`defs`, the new
        type's) where one of them isn't private, which would show or drop what the user can't see. The fields are
        None when `sent` is."""
        hidden = [d.key for d in stored_defs if d.private]
        still = {d.key for d in defs if d.private}
        lost = [key for key in hidden if key not in still]
        if (sent is None and not lost) or self.booking_fields(stored, [*stored_defs, *defs]):
            return (None if sent is None else dict(sent)), []
        private = {*hidden, *still}
        keys = [key for key in sent or {} if key in private]
        keys += [key for key in lost if key not in keys]
        issues = [Issue("field.private", ("fields", key)) for key in keys]
        if sent is None:
            return None, issues
        kept = {key: value for key, value in values.items() if key in hidden}
        return {**{key: value for key, value in sent.items() if key not in private}, **kept}, issues

    def unseen_fields(
        self, stored: BookingOut | SeriesOut, stored_defs: Sequence[FieldDef], defs: Sequence[FieldDef]
    ) -> frozenset[str]:
        """The private fields a write keeps as stored because the user may not see them (`written_fields`): those
        private in both the stored type and the new one, unless they're allowed `booking.view_private`. An empty one
        that is required isn't held against them (`Plan.unseen`)."""
        still = {d.key for d in defs if d.private}
        kept = frozenset(d.key for d in stored_defs if d.private and d.key in still)
        if not kept or self.booking_fields(stored, [*stored_defs, *defs]):
            return frozenset()
        return kept

    def redacted(self, target: Shown, defs: Sequence[FieldDef]) -> Shown:
        """The booking or series as the user may see it: without private fields' values unless they may see them
        (M3 spec §4.6). Nothing else changes."""
        if self.booking_fields(target, defs):
            return target
        return target.model_copy(update={"fields": redact_fields(target.fields, defs)})

    def redacted_resource(self, resource: ResourceOut, defs: Sequence[FieldDef]) -> ResourceOut:
        """The resource without its private fields' values, nor a person's `active_until` (a resource of a type that
        holds people, M3 spec §2.3), unless the user may see them (`resource.view_private`, asked only when there's
        something to hide)."""
        dated = resource.active_until is not None and self.holds_people(resource.resource_type_id)
        keys = [d.key for d in defs if d.private]
        if (not keys and not dated) or self._ask("resource.view_private", resource):
            return resource
        update: dict[str, object] = {"fields": redact_fields(resource.fields, defs)}
        if dated:
            update["active_until"] = None
        return resource.model_copy(update=update)

    def sees_last_day(self, resource: ResourceOut) -> bool:
        """Whether the user may see the resource's `active_until`, whatever it holds (None or a date), so that what
        a read or a write does with it tells nothing of it: unless its type holds people, or they may see its private
        fields (`resource.view_private`, the question `redacted_resource` asks)."""
        return not self.holds_people(resource.resource_type_id) or self._ask("resource.view_private", resource)

    def holds_people(self, resource_type_id: uuid.UUID) -> bool:
        """Whether the resource type's rows are people (`people`); without hooks, nothing is hidden: False."""
        if self._ctx.hooks is None:
            return False
        return self._ctx.people_types(self._s, [resource_type_id]).get(resource_type_id, False)

    def written_resource_fields(
        self,
        stored: ResourceOut,
        values: Mapping[str, object],
        stored_defs: Sequence[FieldDef],
        defs: Sequence[FieldDef],
        sent: Mapping[str, object] | None,
    ) -> tuple[dict[str, object] | None, list[Issue]]:
        """The `fields` a resource write saves, and its `field.private` issues (M3 spec §4.3 as for bookings, M10 spec
        §3.2). A user not allowed `resource.view_private` on the stored resource (asked only when its type or the new
        one has private fields) can't touch its private fields: they keep their stored `values`; sending one is 422
        `field.private` at `fields/<key>`, whatever its value; and so is changing to a type where one of them isn't
        private. Values a removed field left behind, under keys the stored type doesn't define, count as private
        fields: moving to a type that defines one publicly would show them (M3 spec §4.8). The fields are None when
        `sent` is."""
        defined = {d.key for d in stored_defs}
        leftovers = [key for key in values if key not in defined]
        hidden = [*(d.key for d in stored_defs if d.private), *leftovers]
        still = {d.key for d in defs if d.private}
        shown = {d.key for d in defs if not d.private}
        lost = [key for key in hidden if key not in still and (key in shown or key not in leftovers)]
        private = {*hidden, *still}
        if (sent is None and not lost) or self.resource_fields(stored, sorted(private)):
            return (None if sent is None else dict(sent)), []
        keys = [key for key in sent or {} if key in private]
        keys += [key for key in lost if key not in keys]
        issues = [Issue("field.private", ("fields", key)) for key in keys]
        if sent is None:
            return None, issues
        kept = {key: value for key, value in values.items() if key in hidden}
        return {**{key: value for key, value in sent.items() if key not in private}, **kept}, issues

    def resource_fields(self, resource: ResourceOut, keys: Collection[str]) -> bool:
        """Whether the user may see the resource's private fields `keys` (`resource.view_private`), asked only when
        there are some."""
        return not keys or self._ask("resource.view_private", resource)

    def private_days(self, quota: QuotaOut) -> PrivateDays:
        """Which of the quota's numbers tell about private bookings (§4.5), for what the methods below ask of them."""
        return PrivateDays(self._s, quota, partial(self._ctx.private_types, self._s))

    def quota_action(
        self, quota: QuotaOut, subject: str, private: Callable[[str], bool], *, own_balances: bool = True
    ) -> str | None:
        """The action that guards the subject's numbers of the quota, if any: `quota.view_private` when they tell about
        private bookings (M3 spec §4.5), which `private` says, asked only where a host decides; else
        `quota.view_balance` when its `balances` is `own` (M8 spec §4.5) and `own_balances`, which the booking check's
        findings and usage lines leave out (§4.5's last point)."""
        if self._ctx.hooks is None:
            return None
        if private(subject):
            return "quota.view_private"
        if own_balances and quota.balances == "own":
            return "quota.view_balance"
        return None

    def quota_subject_then(
        self, quota: QuotaOut, subject: str, user_id: str | None, *, counted_private: bool, balances_own: bool = False
    ) -> bool:
        """Whether the user may see a subject's grant or allowance as an event knew it: whether it told about private
        bookings then, or the quota had `balances: own`, and the user the subject was (M3 spec §5.3). Not kept."""
        if self._ctx.hooks is None or not (counted_private or balances_own):
            return True
        action = "quota.view_private" if counted_private else "quota.view_balance"
        return self._ctx.allowed(action, _quota_subject(quota, subject, user_id))

    def publishes_quota(self, before: QuotaOut, after: QuotaOut) -> bool:
        """Whether a change of the types a quota counts, or of their days, leaves days without a private type that had
        one: every subject's numbers of them would then show (M3 spec §4.5), which publishes them, as making the type
        public does (§4.8). So does turning its carry-over off when that is all that hides the later periods."""
        if self._ctx.hooks is None:
            return False
        days = self.private_days(after)
        if before.carry_over is not None and after.carry_over is None and days.carry_over_matters:
            return True
        return not self.private_days(before).within(days)

    def quota_subjects(
        self, quota: QuotaOut, subjects: Iterable[str], private: Callable[[str], bool], *, own_balances: bool = True
    ) -> set[str]:
        """The subjects whose numbers of the quota the user may see: those `quota_action` names no action for, and those
        it allows, each asked with the user the subject is (M3 spec §4.5)."""
        listed = dict.fromkeys(subjects)
        actions = {name: self.quota_action(quota, name, private, own_balances=own_balances) for name in listed}
        asked = {name: action for name, action in actions.items() if action is not None}
        users = subject_users(self._s, quota.per, list(asked))
        refused = {n for n, action in asked.items() if not self._ask(action, _quota_subject(quota, n, users.get(n)))}
        return listed.keys() - refused

    def require_quota_subject(self, quota: QuotaOut, subject: str, private: Callable[[str], bool]) -> None:
        """403 unless the user may see the subject's numbers of the quota (M3 spec §4.5, M8 spec §4.5)."""
        self.require_quota_subjects(quota, [subject], private)

    def require_quota_subjects(self, quota: QuotaOut, subjects: Sequence[str], private: Callable[[str], bool]) -> None:
        """`require_quota_subject` for each, read together."""
        allowed = self.quota_subjects(quota, subjects, private)
        for subject in subjects:
            if subject not in allowed:
                raise Forbidden(f"{self.quota_action(quota, subject, private)} is not allowed")

    def usage(self, quotas: Iterable[QuotaOut], items: Sequence[UsageOut]) -> list[UsageOut]:
        """A dry run's `usage` without the lines whose numbers the user may not see (M3 spec §4.5): a subject's, in a
        period."""
        allowed: set[tuple[uuid.UUID, Span, str]] = set()
        for quota in quotas:
            days = self.private_days(quota)
            lines = [item for item in items if item.quota_id == quota.id]
            for period in dict.fromkeys(_period(line) for line in lines):
                named = [line.subject for line in lines if _period(line) == period]
                shown = self.quota_subjects(quota, named, partial(days.period, period), own_balances=False)
                allowed.update((quota.id, period, subject) for subject in shown)
        return [item for item in items if (item.quota_id, _period(item), item.subject) in allowed]

    def split(self, ids: Iterable[uuid.UUID], workspace_id: uuid.UUID) -> SplitIds:
        """Booking ids that the user may see listed, and the others counted by workspace (M3 spec §4.4). Ids of
        bookings that don't exist are left out. A few queries, however many ids there are."""
        return self.split_each([ids], workspace_id)[0]

    def split_each(self, groups: Sequence[Iterable[uuid.UUID]], workspace_id: uuid.UUID) -> list[SplitIds]:
        """`split` for each of several groups of ids (a check's findings), in the same few queries."""
        wanted = [list(dict.fromkeys(group)) for group in groups]
        every = list(dict.fromkeys(id for group in wanted for id in group))
        if not every:
            return [SplitIds([], 0, 0) for _ in wanted]
        rows = self._s.scalars(
            select(Booking).where(Booking.id.in_(every)).options(selectinload(Booking.allocations))
        ).all()
        types = self._s.scalars(select(BookingType).where(BookingType.id.in_({r.booking_type_id for r in rows})))
        defs = {t.id: field_defs(t.field_defs) for t in types}
        found = {row.id: booking_out(row, defs[row.booking_type_id]) for row in rows}
        self.prime(found.values())
        return [self._split(group, found, workspace_id) for group in wanted]

    def _split(
        self, wanted: list[uuid.UUID], found: Mapping[uuid.UUID, BookingOut], workspace_id: uuid.UUID
    ) -> SplitIds:
        listed: list[uuid.UUID] = []
        private = other_workspaces = 0
        for id in wanted:
            booking = found.get(id)
            if booking is None:
                continue
            if self.booking(booking):
                listed.append(id)
            elif booking.workspace_id == workspace_id:
                private += 1
            else:
                other_workspaces += 1
        return SplitIds(listed, private, other_workspaces)

    def _ask(self, action: str, target: object, facts: BookingFacts | None = None) -> bool:
        if self._ctx.hooks is None:
            return True
        if facts is not None:  # an event's, not kept
            return self._ctx.allowed(action, target, booking=facts)
        key = _key(action, target)
        if key is None:
            return self._ctx.allowed(action, target)
        answer = self._answers.get(key)
        if answer is None:
            answer = self._answers[key] = self._ctx.allowed(action, target)
        return answer


def _key(action: str, target: object) -> tuple[object, ...] | None:
    """What an answer is kept under: the record and its version, so a changed record is asked about again. Drafts
    aren't kept."""
    if isinstance(target, BookingOut | SeriesOut):
        return (action, target.id, target.version)
    if isinstance(target, ResourceOut):
        return (action, target.id, target.updated_at)
    if isinstance(target, QuotaSubject):
        return (action, target.quota.id, target.subject)
    return None


def _period(line: UsageOut) -> Span:
    return line.period_start, line.period_end


def _quota_subject(quota: QuotaOut, subject: str, user_id: str | None) -> QuotaSubject:
    group_id = subject if quota.per == "group" else None
    return QuotaSubject(quota=quota, subject=subject, user_id=user_id, group_id=group_id)


def subject_users(s: OSSession, per: str, subjects: Sequence[str]) -> dict[str, str]:
    """The user each quota subject is (M3 spec §4.5): the subject itself for `per: user`, the user the resource is for
    `per: resource`, nobody for `per: group` and `per: workspace`."""
    if per == "user":
        return {subject: subject for subject in subjects if subject}
    if per != "resource":
        return {}
    ids: dict[str, uuid.UUID] = {}
    for subject in subjects:
        try:
            ids[subject] = uuid.UUID(subject)
        except ValueError:
            continue
    users = access.users_of(s, ids.values())
    return {subject: users[id] for subject, id in ids.items() if id in users}


def redact_fields(values: Mapping[str, object], defs: Sequence[FieldDef]) -> dict[str, object]:
    """The values without those of private fields, as if they weren't set (M3 spec §4.6)."""
    private = {d.key for d in defs if d.private}
    return {key: value for key, value in values.items() if key not in private}


def private_block_id(booking_id: uuid.UUID) -> uuid.UUID:
    """The id of a booking's private block: the same across changes, without telling when the booking was made."""
    return uuid.uuid5(PRIVATE_BLOCK_NAMESPACE, str(booking_id))


def private_block(booking: BookingOut, label: str) -> PrivateBookingOut:
    """A booking the user may not view, as the timeline shows it (M3 spec §4.7)."""
    return PrivateBookingOut(
        id=private_block_id(booking.id),
        resources=booking.resources,
        start=booking.start,
        end=booking.end,
        label=label,
    )
