"""Free time (M9 spec §5.1): when the given resources of a workspace are free, read in one
read as the person, worked out by `engine.free`. It says nothing about who holds a resource or why."""

import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Final

from sqlalchemy import select

from ..engine import ACTIVE_STATUSES, Allocation, Blocks, BookingSpec, BookingStatus, OnConflict
from ..engine.durations import Duration, add_duration, parse_duration
from ..engine.fields import Issue
from ..engine.free import FreeQuery, ResourceFacts, default_step, free_at, free_slots
from ..engine.localtime import zone
from ..engine.rules import AllowedUsersRule, Granularity, PluginRule, TypeRules, allowed_users_refusal, applicable
from ..errors import ValidationFailed
from ..schemas import FreeIssueOut, FreeSlotOut, FreeTimeOut, ResourceFreeOut, to_json_value
from ..storage.models import Booking, BookingResource, BookingType, Resource, Workspace, WorkspaceNode
from ..storage.tenant import OSSession
from .blocked_periods import covering_periods
from .booking_types import type_rules
from .calendars import resolved_calendars, resource_calendar_id
from .context import Context, check_calendar_window, get_or_404, raise_issues
from .convert import workspace_out
from .principals import plugin_refusals
from .rule_read import SessionRead

__all__ = ["MAX_EACH_RESOURCES", "MAX_FREE_RESOURCES", "MAX_FREE_WINDOW", "Availability"]

MAX_FREE_WINDOW: Final = timedelta(days=62)
MAX_FREE_RESOURCES: Final = 20
MAX_FREE_SLOTS: Final = 50
MAX_EACH_RESOURCES: Final = 100
_HIDDEN: Final = ("booking_ids", "involved_ids")  # whose bookings: never said here
_CAPACITY: Final = ("booking.conflict", "booking.over_capacity")
_PAD: Final = timedelta(hours=3)  # as the engine pads: a calendar length isn't monotone across a fold
_REFERENCE: Final = datetime(2001, 1, 1).astimezone(zone("UTC"))


def _invalid(path: tuple[str | int, ...], reason: str) -> Issue:
    return Issue("value.invalid", path, {"reason": reason})


def _length(text: str) -> Duration:
    """The slot's length: an ISO 8601 duration, longer than zero, at most 62 days."""
    try:
        length = parse_duration(text)
    except ValueError:
        raise ValidationFailed([_invalid(("length",), "duration")]) from None
    span = add_duration(_REFERENCE, length, zone("UTC")) - _REFERENCE
    if span <= timedelta(0):
        raise ValidationFailed([_invalid(("length",), "not_positive")])
    if span > MAX_FREE_WINDOW:
        raise ValidationFailed(
            [Issue("value.invalid", ("length",), {"reason": "window_too_long", "max_days": MAX_FREE_WINDOW.days})]
        )
    return length


def _step_minutes(text: str) -> int:
    """A step of whole minutes (days and hours count as their minutes), from one minute to a day."""
    try:
        step = parse_duration(text)
    except ValueError:
        raise ValidationFailed([_invalid(("step",), "step")]) from None
    minutes = step.days * 1440 + step.hours * 60 + step.minutes
    if step.years or step.months or step.weeks or step.seconds or not 1 <= minutes <= 1440:
        raise ValidationFailed([_invalid(("step",), "step")])
    return minutes


def _grid_step(rules: TypeRules) -> int | None:
    match rules.granularity:
        case Granularity.ANY:
            return None
        case Granularity.MINUTE:
            return rules.minute_step
        case Granularity.HALF_DAY:
            return 720
        case Granularity.DAY:
            return 1440


class Availability:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def free(
        self,
        workspace_id: uuid.UUID,
        resource_ids: Sequence[uuid.UUID],
        *,
        start: datetime,
        end: datetime,
        length: str,
        booking_type_id: uuid.UUID | None = None,
        amount: Decimal | None = None,
        step: str | None = None,
    ) -> FreeTimeOut:
        """The slots of `[start, end)` (at most 62 days) of `length` in which every resource of `resource_ids` (1–20,
        in the workspace's tree) is free, on the `step` grid in the workspace's zone (decision 3).
        With `booking_type_id`, the type's rules, pools and default amount; and when its `allowed_users` rule refuses
        the caller a resource, or the resource isn't of a type it books (M10 spec §3.6), that resource is `refused` and
        no slot is offered. Needs `workspace.view`."""
        ctx = self._ctx
        start, end = check_calendar_window(start, end)
        issues: list[Issue] = []
        if end - start > MAX_FREE_WINDOW:
            issues.append(Issue("value.invalid", ("to",), {"reason": "window_too_long", "max_days": 62}))
        if not 1 <= len(resource_ids) <= MAX_FREE_RESOURCES:
            issues.append(_invalid(("resource_id",), "count"))
        if amount is not None and not amount > 0:
            issues.append(_invalid(("amount",), "not_positive"))
        raise_issues(issues)
        slot_length = _length(length)
        asked_step = _step_minutes(step) if step is not None else None
        ids = list(dict.fromkeys(resource_ids))
        with ctx.read() as s:
            workspace = get_or_404(s, Workspace, workspace_id)
            ctx.authorize("workspace.view", workspace_out(workspace))
            booking_type: BookingType | None = None
            rules: TypeRules | None = None
            if booking_type_id is not None:
                booking_type = s.get(BookingType, booking_type_id)
                if booking_type is None or booking_type.workspace_id != workspace_id:
                    raise ValidationFailed(
                        [Issue("reference.not_found", ("booking_type_id",), {"id": str(booking_type_id)})]
                    )
                if booking_type.prototype:  # M10 spec §3.6
                    raise ValidationFailed([Issue("booking_type.prototype", ("booking_type_id",))])
                if booking_type.archived:
                    raise ValidationFailed([Issue("booking_type.archived", ("booking_type_id",))])
                rules = type_rules(booking_type)
            grid = _grid_step(rules) if rules is not None else None
            step_minutes = asked_step if asked_step is not None else default_step(rules)
            if grid is not None and step_minutes % grid:
                raise ValidationFailed([_invalid(("step",), "off_grid")])
            in_tree = set(
                s.scalars(
                    select(WorkspaceNode.resource_id).where(
                        WorkspaceNode.workspace_id == workspace_id, WorkspaceNode.resource_id.is_not(None)
                    )
                )
            )
            raise_issues(
                [_invalid(("resource_id", index), "not_in_tree") for index, id in enumerate(ids) if id not in in_tree]
            )
            rows = {r.id: r for r in s.scalars(select(Resource).where(Resource.id.in_(ids)))}
            if booking_type is not None and rules is not None:
                allowed = {uuid.UUID(id) for id in booking_type.resource_type_ids or ()}
                other = [id for id in ids if allowed and rows[id].resource_type_id not in allowed]  # M10 spec §3.6
                mine = self._refused(s, workspace_id, booking_type.id, rules, ids)
                refused = [*other, *(id for id in mine if id not in other)]
                if refused:
                    return FreeTimeOut(slots=[], cut=False, refused=refused)
            uses = {id: resource_calendar_id(rows[id]) for id in ids}
            calendars = resolved_calendars(s, {c for c in uses.values() if c is not None})
            facts = [
                ResourceFacts(str(id), rows[id].capacity, None if (used := uses[id]) is None else calendars.get(used))
                for id in ids
            ]
            tz = zone(workspace.time_zone)
            low = start - _PAD
            try:
                high = add_duration(end, slot_length, tz) + _PAD
            except OverflowError:
                high = end + MAX_FREE_WINDOW + _PAD
            existing = self._bookings(s, ids, low, high)
            periods = covering_periods(s, workspace_id, low, high)
            now = ctx.now()
        if amount is None:
            amount = Decimal(1) if booking_type is None else booking_type.default_amount
        query = FreeQuery(
            start=start,
            end=end,
            length=slot_length,
            step_minutes=step_minutes,
            amount=amount,
            tz=tz,
            now=now,
            workspace_id=str(workspace_id),
            booking_type_id=str(booking_type.id) if booking_type is not None else "",
            blocks=Blocks(booking_type.blocks) if booking_type is not None else Blocks.EVERYWHERE,
            rules=rules,
            limit=MAX_FREE_SLOTS,
        )
        found = free_slots(query, facts, existing, periods)
        return FreeTimeOut(
            slots=[
                FreeSlotOut(start=x.start.astimezone(tz), end=x.end.astimezone(tz), resources=ids) for x in found.slots
            ],
            cut=found.cut,
            refused=[],
        )

    def free_each(
        self,
        workspace_id: uuid.UUID,
        resource_ids: Sequence[uuid.UUID],
        *,
        start: datetime,
        end: datetime,
        booking_type_id: uuid.UUID,
        amount: Decimal | None = None,
    ) -> list[ResourceFreeOut]:
        """Each resource of `resource_ids` (1–100, in the workspace's tree) at `[start, end)` on its own (M10 spec
        §6.3): what a booking of the type, of `amount` (default: the type's), would draw from the checks free time
        makes, as a dry run of it finds them, `booking.refused` when the type's rules refuse the caller the resource,
        and the units left. In one read, however many resources. Needs `workspace.view`."""
        ctx = self._ctx
        start, end = check_calendar_window(start, end)
        issues: list[Issue] = []
        if not 1 <= len(resource_ids) <= MAX_EACH_RESOURCES:
            issues.append(_invalid(("resource_id",), "count"))
        if amount is not None and not amount > 0:
            issues.append(_invalid(("amount",), "not_positive"))
        raise_issues(issues)
        ids = list(dict.fromkeys(resource_ids))
        with ctx.read() as s:
            workspace = get_or_404(s, Workspace, workspace_id)
            ctx.authorize("workspace.view", workspace_out(workspace))
            booking_type = s.get(BookingType, booking_type_id)
            if booking_type is None or booking_type.workspace_id != workspace_id:
                raise ValidationFailed(
                    [Issue("reference.not_found", ("booking_type_id",), {"id": str(booking_type_id)})]
                )
            if booking_type.prototype:  # M10 spec §3.6
                raise ValidationFailed([Issue("booking_type.prototype", ("booking_type_id",))])
            if booking_type.archived:
                raise ValidationFailed([Issue("booking_type.archived", ("booking_type_id",))])
            rules = type_rules(booking_type)
            in_tree = set(
                s.scalars(
                    select(WorkspaceNode.resource_id).where(
                        WorkspaceNode.workspace_id == workspace_id, WorkspaceNode.resource_id.in_(ids)
                    )
                )
            )
            raise_issues(
                [_invalid(("resource_id", index), "not_in_tree") for index, id in enumerate(ids) if id not in in_tree]
            )
            rows = {r.id: r for r in s.scalars(select(Resource).where(Resource.id.in_(ids)))}
            allowed = {uuid.UUID(id) for id in booking_type.resource_type_ids or ()}
            refused = {id for id in ids if allowed and rows[id].resource_type_id not in allowed}  # M10 spec §3.6
            refused |= set(self._refused(s, workspace_id, booking_type.id, rules, ids))
            uses = {id: resource_calendar_id(rows[id]) for id in ids}
            calendars = resolved_calendars(s, {c for c in uses.values() if c is not None})
            facts = [
                ResourceFacts(str(id), rows[id].capacity, None if (used := uses[id]) is None else calendars.get(used))
                for id in ids
            ]
            existing = self._bookings(s, ids, start, end)
            periods = covering_periods(s, workspace_id, start, end)
            now = ctx.now()
        candidate = BookingSpec(
            id="free-each",
            workspace_id=str(workspace_id),
            blocks=Blocks(booking_type.blocks),
            on_conflict=OnConflict(booking_type.on_conflict),
            start=start,
            end=end,
            allocations=(Allocation("", amount if amount is not None else booking_type.default_amount),),
            booking_type_id=str(booking_type.id),
            created_by=ctx.user.id,
        )
        found = free_at(
            candidate,
            rules,
            resources=facts,
            existing=existing,
            periods=periods,
            tz=zone(workspace.time_zone),
            now=now,
        )
        answers: list[ResourceFreeOut] = []
        for id, each in zip(ids, found, strict=True):
            name = {"resource_name": rows[id].name}
            shown = [
                FreeIssueOut(
                    code=f.code,
                    params=to_json_value({k: v for k, v in f.params.items() if k not in _HIDDEN} | name),
                )
                for f in each.findings
            ]
            if id in refused:  # after the rules and blocked periods, before capacity
                before = len([f for f in each.findings if f.code not in _CAPACITY])
                shown.insert(before, FreeIssueOut(code="booking.refused", params=to_json_value(name)))
            answers.append(ResourceFreeOut(resource_id=id, left=each.left, issues=shown))
        return answers

    def _refused(
        self,
        s: OSSession,
        workspace_id: uuid.UUID,
        booking_type_id: uuid.UUID,
        rules: TypeRules,
        ids: Sequence[uuid.UUID],
    ) -> list[uuid.UUID]:
        """The resources of `ids` the type's `allowed_users` rules refuse the caller, rejecting or warning (decision 2:
        an offered slot draws no warning), as the booking check decides (`allowed_users_refusal`), and those its
        plugin rules' kinds refuse by `refused_resources` (M10 spec §3.8): each rule only for the resources it covers
        (§3.7)."""
        reach = applicable(rules.rules, [str(id) for id in ids])
        checked = [
            (index, rule, covered)
            for index, (rule, covered) in enumerate(zip(rules.rules, reach, strict=True))
            if isinstance(rule, AllowedUsersRule | PluginRule) and covered
        ]
        if not checked:
            return []
        read = SessionRead(self._ctx, s, workspace_id)
        user = self._ctx.user.id
        groups = read.user_groups(user)
        resources = read.resources([str(id) for id in ids])
        kinds = read.resource_types()
        by_plugins: set[str] = set()
        for index, rule, covered in checked:
            if isinstance(rule, PluginRule):
                type_id = str(booking_type_id)
                by_plugins |= plugin_refusals(self._ctx, rule, read, s, user, groups, type_id, index, covered)
        refused: list[uuid.UUID] = []
        for id in ids:
            if str(id) in by_plugins:
                refused.append(id)
                continue
            resource = resources.get(str(id))
            kind = None if resource is None else kinds.get(resource.resource_type_id)
            if resource is None or kind is None:
                continue
            if any(
                isinstance(rule, AllowedUsersRule)
                and str(id) in covered
                and allowed_users_refusal(rule, kind.field_defs, resource.fields, user, groups)
                for _, rule, covered in checked
            ):
                refused.append(id)
        return refused

    @staticmethod
    def _bookings(s: OSSession, ids: Sequence[uuid.UUID], low: datetime, high: datetime) -> list[BookingSpec]:
        """The active bookings of every workspace on these resources that touch `[low, high)`, as the engine sees
        them (as `booking_steps.check` reads them)."""
        using = select(BookingResource.booking_id).where(BookingResource.resource_id.in_(ids))
        rows = s.execute(
            select(Booking, BookingType)
            .join(BookingType, BookingType.id == Booking.booking_type_id)
            .where(
                Booking.id.in_(using),
                Booking.status.in_([status.value for status in ACTIVE_STATUSES]),
                Booking.start_at < high,
                Booking.end_at > low,
            )
        ).all()
        return [
            BookingSpec(
                id=str(b.id),
                workspace_id=str(b.workspace_id),
                blocks=Blocks(t.blocks),
                on_conflict=OnConflict(t.on_conflict),
                start=b.start_at,
                end=b.end_at,
                allocations=tuple(Allocation(str(a.resource_id), a.amount) for a in b.allocations),
                booking_type_id=str(b.booking_type_id),
                created_by=b.created_by,
                booked_for=b.booked_for,
                status=BookingStatus(b.status),
            )
            for b, t in rows
        ]
