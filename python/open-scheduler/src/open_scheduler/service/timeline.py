"""The timeline: everything one view needs, plus busy blocks from other workspaces (spec §5.3), and the non-working
time and blocked periods to draw behind the bookings (M2 spec §10.1).

Each booking shows once, as what the user may see of it (M3 spec §4.7). The workspace's bookings the user may view
are listed, redacted (§4.6); the others are private blocks, with only their resources, times and their type's label.
Other workspaces' `everywhere` and `shared` bookings on resources of this tree are listed in `others` when the user may
view them, with only the names and colours of their types and workspaces; the rest make up the busy blocks: a step
function of the load they put on each resource, with only resource, start, end and load: no ids, types, fields or
booking boundaries.

Only requested and confirmed bookings are drawn or counted; declined and cancelled ones leave the timeline (M2 spec
§5.1).

What the user may do comes from the host's hook (M3 spec §3.8): `workspace.book` and `workspace.admin` with the
workspace, and for each booking in `bookings` `booking.update`, `.delete`, `.cancel` and `.approve`, each with the
booking's facts. `approve` is asked of confirmed bookings too: an edit can send one back for approval, and the UI
offers it only when the status fits.

`last_seq`, the log's last seq, is read before anything else, so the timeline holds at least the events up to it: a
stream opened after it misses nothing (M3 spec §6.1). Where each booking shows is `place`, which the stream shares.
"""

import uuid
from collections import defaultdict
from collections.abc import Callable, Collection, Sequence
from datetime import datetime
from decimal import Decimal
from functools import partial
from itertools import pairwise
from typing import Literal

from sqlalchemy import and_, false, or_, select

from ..engine import ACTIVE_STATUSES, Blocks
from ..engine.calendars import localized, non_working
from ..engine.fields import FieldDef
from ..engine.localtime import zone
from ..hooks import BookingFacts
from ..schemas import (
    BookingAction,
    BookingOut,
    BusyBlock,
    NodeOut,
    NonWorkingOut,
    OtherBookingTypeOut,
    OtherWorkspaceOut,
    ResourceOut,
    TimelineOut,
    UserOut,
    WorkspaceAction,
    WorkspaceOut,
)
from ..storage.models import (
    BlockedPeriod,
    Booking,
    BookingResource,
    BookingSeries,
    BookingType,
    Resource,
    ResourceType,
    Workspace,
    WorkspaceNode,
)
from ..storage.tenant import OSSession
from . import events, stages
from .booking_status import series_stages
from .calendars import resolved_calendars, resource_calendar_id
from .context import EARLIEST_CALENDAR_TIME, LATEST_CALENDAR_TIME, Context, check_window, field_defs, get_or_404
from .convert import (
    blocked_period_out,
    booking_out,
    booking_type_out,
    node_out,
    resource_out,
    resource_type_out,
    workspace_out,
)
from .names import name_groups, resources_principal_keys, split_keys
from .series import series_actions, template_draft
from .users import name_users
from .visibility import Visibility, private_block

__all__ = ["Place", "booking_actions", "build_timeline", "busy_blocks", "place", "workspace_actions"]

_WORKSPACE_ACTIONS: tuple[tuple[WorkspaceAction, str], ...] = (
    ("book", "workspace.book"),
    ("book_others", "workspace.book_others"),
    ("approve", "workspace.approve"),
    ("override", "workspace.override"),
    ("admin", "workspace.admin"),
)
_BOOKING_ACTIONS: tuple[BookingAction, ...] = ("update", "delete", "cancel", "approve")
_WHILE_OUT = frozenset({"delete", "cancel"})  # refused while a loan is out: 409 `booking.checked_out` (M8 spec §5.1)
_BLOCKING = frozenset({Blocks.EVERYWHERE.value, Blocks.SHARED.value})

Place = Literal["bookings", "private_bookings", "others", "busy"]


def place(
    workspace_id: uuid.UUID,
    tree: Collection[uuid.UUID],
    booking: BookingOut,
    blocks: str,
    viewable: Callable[[], bool],
) -> Place | None:
    """Where the timeline of `workspace_id`, whose tree holds the resources `tree`, shows the booking (M3 spec §4.7):
    an active booking of the workspace in `bookings` when the user may view it, else in `private_bookings`; an active
    booking of another workspace whose type blocks `everywhere` or `shared` (`blocks`) on a resource of the tree in
    `others` when the user may view it, else in the load of `busy`; anything else nowhere. `viewable` asks
    `booking.view`, only when the answer matters."""
    if booking.status not in ACTIVE_STATUSES:
        return None
    if booking.workspace_id == workspace_id:
        return "bookings" if viewable() else "private_bookings"
    if blocks not in _BLOCKING or not any(a.resource_id in tree for a in booking.resources):
        return None
    return "others" if viewable() else "busy"


def workspace_actions(ctx: Context, workspace: WorkspaceOut) -> list[WorkspaceAction]:
    """What the hook allows the user in the workspace, as hints for a UI (M3 spec §3.8, M5 spec §3.2)."""
    return [name for name, action in _WORKSPACE_ACTIONS if ctx.allowed(action, workspace)]


def booking_actions(
    ctx: Context,
    booking: BookingOut,
    *,
    facts: BookingFacts | None = None,
    view_private: bool = False,
    substitute: bool = False,
) -> list[BookingAction]:
    """What the user may do with a booking the timeline lists in `bookings`: each check with `facts`, or else the facts
    derived from the rows (`Visibility.prime` read them); without hooks, everything is allowed and nothing is
    derived. `view_private` is listed when the caller says the booking's type has private fields and the user may see
    them, which the caller has already asked to hide them (M5 spec §3.3). Facts given never substitute (they are about
    then); with `substitute`, a refused `approve` on a request is asked again as a read asks it, when the user stands
    in for someone in its workspace today, so a live update offers a substitute what a reload would."""
    out = booking.checked_out_at is not None and booking.returned_at is None  # cancel and delete wait for its return
    names: list[BookingAction] = [
        name
        for name in _BOOKING_ACTIONS
        if not (out and name in _WHILE_OUT) and ctx.allowed(f"booking.{name}", booking, booking=facts)
    ]
    if substitute and facts is not None and "approve" not in names and booking.approval_stage is not None:
        with ctx.operation() as s:
            if stages.stands_in(ctx, s, booking.workspace_id) and ctx.allowed("booking.approve", booking):
                names.append("approve")  # the last of _BOOKING_ACTIONS: the order stays
    handover = _handover_action(booking)
    if handover is not None and ctx.allowed("booking.handover", booking, booking=facts):
        names.append(handover)
    return [*names, "view_private"] if view_private else names


def _handover_action(booking: BookingOut) -> BookingAction | None:
    """The handover a booking's state allows (M8 spec §5.1): `check_out` for a confirmed
    booking of a type with handover, not out or back; `return` for one that's out. Not the clock: a check-out more than
    a day before the start is the route's refusal (`handover.too_early`), and clients offer it within a day by their
    own clock, so an open page's `allowed` doesn't age."""
    if booking.checked_out_at is not None:
        return "return" if booking.returned_at is None else None
    if booking.handover == "none" or booking.status != "confirmed" or booking.returned_at is not None:
        return None
    return "check_out"


def busy_blocks(
    resource_id: uuid.UUID, loads: list[tuple[datetime, datetime, Decimal]], start: datetime, end: datetime
) -> list[BusyBlock]:
    """Sum `loads` into constant stretches above zero, clipped to `[start, end)`; equal neighbours merge."""
    deltas: dict[datetime, Decimal] = defaultdict(Decimal)
    for begin, finish, amount in loads:
        begin, finish = max(begin, start), min(finish, end)
        if begin < finish:
            deltas[begin] += amount
            deltas[finish] -= amount
    blocks: list[BusyBlock] = []
    load = Decimal(0)
    points = sorted(deltas)
    for moment, following in pairwise(points):
        load += deltas[moment]
        if load <= 0:
            continue
        previous = blocks[-1] if blocks else None
        if previous is not None and previous.end == moment and previous.load == load:
            blocks[-1] = previous.model_copy(update={"end": following})
        else:
            blocks.append(BusyBlock(resource_id=resource_id, start=moment, end=following, load=load))
    return blocks


def build_timeline(
    ctx: Context,
    workspace_id: uuid.UUID,
    start: datetime | None,
    end: datetime | None,
    locale: str | None = None,
    *,
    include_inactive: bool = False,
) -> TimelineOut:
    """`locale` picks the language of holiday names (None: each country's own). A resource whose `active_until` is
    before the window's first day, in the workspace's zone, and that has no booking in the window is left out with its
    node, its children moving up to the nearest node kept, unless `include_inactive` (M10 spec §3.15). A person's last
    day the user may not see counts from today instead of the window's first day (`_active`)."""
    with ctx.read() as s:
        last_seq = events.position(s, ctx.tenant_id)[0]  # first: the timeline holds at least the events up to it
        workspace = get_or_404(s, Workspace, workspace_id)
        workspace_view = workspace_out(workspace)
        ctx.authorize("workspace.view", workspace_view)
        start, end = check_window(start, end)
        visibility = Visibility(ctx, s)

        nodes = list(
            s.scalars(
                select(WorkspaceNode)
                .where(WorkspaceNode.workspace_id == workspace_id)
                .order_by(WorkspaceNode.position, WorkspaceNode.id)
            )
        )
        resource_ids = [n.resource_id for n in nodes if n.resource_id is not None]
        resources = list(s.scalars(select(Resource).where(Resource.id.in_(resource_ids)).order_by(Resource.id)))
        type_ids = {r.resource_type_id for r in resources}
        resource_types = list(
            s.scalars(select(ResourceType).where(ResourceType.id.in_(type_ids)).order_by(ResourceType.id))
        )
        resource_defs = {t.id: field_defs(t.field_defs) for t in resource_types}
        booking_types = list(
            s.scalars(select(BookingType).where(BookingType.workspace_id == workspace_id).order_by(BookingType.id))
        )
        booking_defs = {t.id: field_defs(t.field_defs) for t in booking_types}
        active = [status.value for status in ACTIVE_STATUSES]
        now = ctx.now()
        # A loan still out past its end shows its overdue tail in a later window too.
        late = (
            and_(Booking.checked_out_at.is_not(None), Booking.returned_at.is_(None), Booking.end_at <= start)
            if start < now
            else false()
        )
        bookings = list(
            s.scalars(
                select(Booking)
                .where(
                    Booking.workspace_id == workspace_id,
                    Booking.status.in_(active),
                    Booking.start_at < end,
                    or_(Booking.end_at > start, late),
                )
                .order_by(Booking.start_at, Booking.id)
            )
        )
        before_window = {b.id for b in bookings if b.end_at <= start}

        using = select(BookingResource.booking_id).where(BookingResource.resource_id.in_(resource_ids))
        others = list(
            s.scalars(
                select(Booking)
                .join(BookingType, BookingType.id == Booking.booking_type_id)
                .where(
                    Booking.workspace_id != workspace_id,
                    Booking.status.in_(active),
                    BookingType.blocks.in_([Blocks.EVERYWHERE.value, Blocks.SHARED.value]),
                    Booking.id.in_(using),
                    Booking.start_at < end,
                    Booking.end_at > start,
                )
                .order_by(Booking.start_at, Booking.id)
            )
        )
        other_types = {
            t.id: t
            for t in s.scalars(select(BookingType).where(BookingType.id.in_({o.booking_type_id for o in others})))
        }
        other_defs = {id: field_defs(t.field_defs) for id, t in other_types.items()}
        shown_nodes = [node_out(n) for n in nodes]
        if not include_inactive:
            within = [*bookings, *others]

            def sees_last_day(r: Resource) -> bool:
                return visibility.sees_last_day(resource_out(r, resource_defs[r.resource_type_id]))

            shown_nodes, resources = _active(nodes, resources, within, start, now, workspace.time_zone, sees_last_day)

        # Who sees what (M3 spec §4.7): every check reads the users of the bookings' rows from one query.
        found = [booking_out(b, booking_defs[b.booking_type_id], now=now) for b in bookings]
        elsewhere = [booking_out(o, other_defs[o.booking_type_id], now=now) for o in others]
        visibility.prime([*found, *elsewhere])
        tree = set(resource_ids)
        blocks = {t.id: t.blocks for t in booking_types} | {id: t.blocks for id, t in other_types.items()}
        placed = {
            b.id: place(workspace_id, tree, b, blocks[b.booking_type_id], partial(visibility.booking, b))
            for b in [*found, *elsewhere]
        }
        listed = [visibility.redacted(b, booking_defs[b.booking_type_id]) for b in found if placed[b.id] == "bookings"]

        def sees_private(booking: BookingOut) -> bool:
            """Whether the booking's type has private fields and the user may see them: the answer `redacted` had."""
            defs = booking_defs[booking.booking_type_id]
            return any(d.private for d in defs) and visibility.booking_fields(booking, defs)

        labels = {t.id: t.private_label for t in booking_types}
        # A private loan before the window has no block: a tail would tell a colleague it's late (decision 19).
        private = [
            private_block(b, labels[b.booking_type_id])
            for b in found
            if placed[b.id] == "private_bookings" and b.id not in before_window
        ]
        shown = [visibility.redacted(o, other_defs[o.booking_type_id]) for o in elsewhere if placed[o.id] == "others"]
        shown_types = sorted({o.booking_type_id for o in shown})
        shown_workspaces = s.scalars(
            select(Workspace).where(Workspace.id.in_({o.workspace_id for o in shown})).order_by(Workspace.id)
        )

        capacities = {r.id: r.capacity for r in resources}
        loads: dict[uuid.UUID, list[tuple[datetime, datetime, Decimal]]] = defaultdict(list)
        for other in others:
            if placed[other.id] != "busy":
                continue  # listed in `others`: the user sees each booking once
            for allocation in other.allocations:
                if allocation.resource_id in capacities:
                    amount = capacities[allocation.resource_id] if allocation.amount is None else allocation.amount
                    loads[allocation.resource_id].append((other.start_at, other.end_at, amount))
        busy = [block for r in resources for block in busy_blocks(r.id, loads.get(r.id, []), start, end)]

        # Calendars are drawn only within the years 2 to 9998, which every zone can hold a day past (as in M1, the
        # timeline itself takes any window in the years 1 to 9999).
        low, high = max(start, EARLIEST_CALENDAR_TIME), min(end, LATEST_CALENDAR_TIME)
        used = sorted({c for r in resources if (c := resource_calendar_id(r)) is not None}) if low < high else []
        calendars = resolved_calendars(s, used)
        holidays = localized(locale)
        off = [
            NonWorkingOut(calendar_id=id, start=part.start, end=part.end, kind=part.kind, name=part.name)
            for id in used
            if id in calendars
            for part in non_working(calendars[id], low, high, holidays)
        ]
        blocked = s.scalars(
            select(BlockedPeriod)
            .where(
                BlockedPeriod.workspace_id == workspace_id, BlockedPeriod.start_at < end, BlockedPeriod.end_at > start
            )
            .order_by(BlockedPeriod.start_at, BlockedPeriod.id)
        )
        listed_series = _listed_series(s, listed)
        stages = series_stages(s, [series.id for series in listed_series], ctx.now())

        answer = TimelineOut(
            workspace=workspace_view,
            user=UserOut(id=ctx.user.id, display_name=ctx.user.display_name),
            nodes=shown_nodes,
            resources=[_shown_resource(visibility, r, resource_defs[r.resource_type_id]) for r in resources],
            resource_types=[resource_type_out(t) for t in resource_types],
            booking_types=[booking_type_out(t) for t in booking_types],
            bookings=listed,
            private_bookings=private,
            others=shown,
            other_booking_types=[
                OtherBookingTypeOut(id=t.id, workspace_id=t.workspace_id, name=t.name, color=t.color)
                for t in (other_types[id] for id in shown_types)
            ],
            other_workspaces=[OtherWorkspaceOut(id=w.id, name=w.name) for w in shown_workspaces],
            busy=busy,
            non_working=off,
            blocked_periods=[blocked_period_out(p) for p in blocked],
            actions=workspace_actions(ctx, workspace_view),
            allowed={b.id: booking_actions(ctx, b, view_private=sees_private(b)) for b in listed},
            series_allowed={
                series.id: series_actions(ctx, template_draft(series, ctx.plugins.field_types, stages[series.id]))
                for series in listed_series
            },
            users=[],  # named below
            last_seq=last_seq,
        )
    # Only `bookings`' people: private blocks and other workspaces' bookings name nobody (M5 spec §12.5). Named after
    # the read has given its connection back, so a host whose lookup reads its own tables on the same engine doesn't
    # wait for this one's.
    # And the principals the shown resources' fields hold: private ones the reader can't see are already gone (M8 §2.1).
    people = {
        id
        for b in answer.bookings
        for id in (b.created_by, b.booked_for, b.checked_out_by, b.returned_by)
        if id is not None
    }
    keys = resources_principal_keys(answer.resources, answer.resource_types)
    users, groups = split_keys(keys)
    named = name_users(ctx.hooks, ctx.tenant_id, people | set(users))
    return answer.model_copy(update={"users": named, "groups": name_groups(ctx.hooks, ctx.tenant_id, groups)})


def _active(
    nodes: Sequence[WorkspaceNode],
    resources: Sequence[Resource],
    bookings: Sequence[Booking],
    start: datetime,
    now: datetime,
    time_zone: str,
    sees_last_day: Callable[[Resource], bool],
) -> tuple[list[NodeOut], list[Resource]]:
    """The tree's nodes and resources without those retired before the window (M10 spec §3.15): `active_until` before
    the window's first day in the workspace's zone, and no booking of the window. A dropped node's children take the
    nearest kept ancestor as their parent, keeping their own positions.

    A person's last day the user may not see (`sees_last_day`, asked only where the answer matters) counts from today
    in that zone instead: they stay until it has passed, whatever the window, and then leave every window they have no
    booking in, so that no window tells the day (M10 spec §4.1)."""
    local = zone(time_zone)
    first_day, today = start.astimezone(local).date(), now.astimezone(local).date()
    used = {a.resource_id for b in bookings for a in b.allocations}

    def is_retired(r: Resource) -> bool:
        if r.active_until is None or r.id in used:
            return False
        by_window, by_today = r.active_until < first_day, r.active_until < today
        if by_window == by_today:
            return by_window
        return by_window if sees_last_day(r) else by_today

    retired = {r.id for r in resources if is_retired(r)}
    if not retired:
        return [node_out(n) for n in nodes], list(resources)
    parents = {n.id: n.parent_id for n in nodes}
    dropped = {n.id for n in nodes if n.resource_id in retired}

    def kept_parent(parent: uuid.UUID | None) -> uuid.UUID | None:
        while parent is not None and parent in dropped:
            parent = parents.get(parent)
        return parent

    shown = [
        node_out(n).model_copy(update={"parent_id": kept_parent(n.parent_id)}) for n in nodes if n.id not in dropped
    ]
    return shown, [r for r in resources if r.id not in retired]


def _listed_series(s: OSSession, listed: Sequence[BookingOut]) -> Sequence[BookingSeries]:
    """The series of the listed occurrences, in one query."""
    ids = sorted({b.series_id for b in listed if b.series_id is not None})
    if not ids:
        return []
    return s.scalars(select(BookingSeries).where(BookingSeries.id.in_(ids)).order_by(BookingSeries.id)).all()


def _shown_resource(visibility: Visibility, resource: Resource, defs: Sequence[FieldDef]) -> ResourceOut:
    """A row's resource without the private fields the user may not see (M3 spec §4.6)."""
    return visibility.redacted_resource(resource_out(resource, defs), defs)
