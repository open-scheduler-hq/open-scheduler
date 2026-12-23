"""Utilization (M5 spec §13): for each resource of a workspace's tree, what its shared bookings use of its capacity,
bucket by bucket, from the bookings of every workspace of the tenant. The numbers come from `engine.utilization`.

The workspace's own bookings count by what their type blocks: `everywhere` as time away, `shared` as booked. Other
workspaces' bookings of either kind count as time away (§13.3), so the numbers don't tell an absence there from an
allocation."""

import uuid
from collections import defaultdict
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal
from fractions import Fraction

from sqlalchemy import SQLColumnExpression, func, select

from ..engine import ACTIVE_STATUSES, Blocks
from ..engine.calendars import working_time
from ..engine.intervals import Interval
from ..engine.localtime import zone
from ..engine.utilization import Load, Measure, ResourceLoads, UtilizationStep, measure, utilization_buckets
from ..schemas import ResourceUtilizationOut, UtilizationBucketOut, UtilizationOut, UtilizationValueOut
from ..storage.models import Booking, BookingResource, BookingType, Resource, Workspace, WorkspaceNode
from .calendars import resolved_calendars, resource_calendar_id
from .context import Context, check_calendar_window, get_or_404
from .convert import node_out, unit_texts_out, workspace_out
from .tree import tree_order

__all__ = ["build_utilization"]

_PLACES = Decimal("0.0001")


def build_utilization(
    ctx: Context,
    workspace_id: uuid.UUID,
    *,
    start: datetime | None,
    end: datetime | None,
    step: UtilizationStep,
    week_start: int,
) -> UtilizationOut:
    """The workspace's utilization over `[start, end)` (at most 400 days) in buckets of `step`; weeks start on
    `week_start` (1 Monday, 7 Sunday). Needs `workspace.view`."""
    with ctx.read() as s:
        workspace = get_or_404(s, Workspace, workspace_id)
        ctx.authorize("workspace.view", workspace_out(workspace))
        start, end = check_calendar_window(start, end)
        tz = zone(workspace.time_zone)
        buckets = utilization_buckets(start, end, step, tz, week_start)

        nodes = [
            node_out(n) for n in s.scalars(select(WorkspaceNode).where(WorkspaceNode.workspace_id == workspace_id))
        ]
        in_tree = [n.resource_id for n in nodes if n.resource_id is not None]
        resources = {r.id: r for r in s.scalars(select(Resource).where(Resource.id.in_(in_tree)))}
        order: list[uuid.UUID] = [
            id for node, _ in tree_order(nodes) if (id := node.resource_id) is not None and id in resources
        ]
        reached = set(order)
        # A node the tree doesn't reach from its roots (not expected: the API keeps the tree whole) still counts.
        order += [r.id for r in sorted(resources.values(), key=lambda r: (r.name, str(r.id))) if r.id not in reached]

        active = [status.value for status in ACTIVE_STATUSES]
        in_this_tree: SQLColumnExpression[uuid.UUID] = BookingResource.resource_id
        if s.get_bind().dialect.name == "sqlite":
            # Hidden from SQLite's planner, which has no statistics: it would look up every resource of the tree for
            # every booking of the window in the index on (booking, resource), seconds for hundreds of people.
            in_this_tree = func.coalesce(BookingResource.resource_id, BookingResource.resource_id)
        rows = s.execute(
            select(
                BookingResource.resource_id,
                BookingResource.amount,
                Booking.start_at,
                Booking.end_at,
                BookingType.blocks,
                Booking.tentative,
                Booking.workspace_id,
                BookingType.privacy,
            )
            .join(Booking, Booking.id == BookingResource.booking_id)
            .join(BookingType, BookingType.id == Booking.booking_type_id)
            .where(
                in_this_tree.in_(order),
                Booking.status.in_(active),
                BookingType.blocks.in_([Blocks.EVERYWHERE.value, Blocks.SHARED.value]),
                Booking.start_at < end,
                Booking.end_at > start,
            )
        )
        away: dict[uuid.UUID, list[Load]] = defaultdict(list)
        booked: dict[uuid.UUID, list[Load]] = defaultdict(list)
        for resource_id, amount, begin, finish, blocks, tentative, where, privacy in rows:
            # Tentative only for this workspace's bookings of a type that isn't private: elsewhere it's firm load, so
            # the share tells nothing of other workspaces or private bookings.
            shown = tentative and where == workspace_id and privacy != "private"
            load = Load(begin, finish, resources[resource_id].capacity if amount is None else amount, shown)
            # Another workspace's load is time away, `everywhere` or `shared` alike: as the timeline's busy blocks, it
            # doesn't tell an absence there (sick leave is health data) from an allocation.
            here_shared = where == workspace_id and blocks == Blocks.SHARED.value
            (booked if here_shared else away)[resource_id].append(load)

        uses = {id: resource_calendar_id(resources[id]) for id in order}
        calendars = resolved_calendars(s, {c for c in uses.values() if c is not None})
        # Each calendar's working time over the window, once: resources of a type usually share one.
        hours: dict[uuid.UUID | None, list[Interval]] = {}
        entries: list[ResourceUtilizationOut] = []
        for id in order:
            resource = resources[id]
            calendar_id = uses[id]
            calendar = None if calendar_id is None else calendars.get(calendar_id)
            key = None if calendar is None else calendar_id
            if key not in hours:
                hours[key] = [(start, end)] if calendar is None else working_time(calendar, start, end)
            working = hours[key]
            found = measure(ResourceLoads(resource.capacity, working, away[id], booked[id]), buckets)
            entries.append(
                ResourceUtilizationOut(
                    resource_id=id,
                    capacity=resource.capacity,
                    capacity_unit=resource.resource_type.capacity_unit,
                    capacity_unit_texts=unit_texts_out(resource.resource_type),
                    values=[_value(value) for value in found],
                )
            )
        return UtilizationOut(
            step=step.value,
            time_zone=workspace.time_zone,
            buckets=[
                UtilizationBucketOut(start=first.astimezone(tz), end=last.astimezone(tz)) for first, last in buckets
            ],
            resources=entries,
        )


def _value(found: Measure) -> UtilizationValueOut:
    ratio = found.ratio
    return UtilizationValueOut(
        state=found.state.value,
        present=_rounded(found.present),
        available=_rounded(found.available),
        booked=_rounded(found.booked),
        ratio=None if ratio is None else _rounded(ratio),
        peak=None if found.peak is None else _rounded(found.peak),
        tentative=_rounded(found.tentative),
    )


def _rounded(value: Fraction) -> Decimal:
    return (Decimal(value.numerator) / Decimal(value.denominator)).quantize(_PLACES, rounding=ROUND_HALF_UP)
