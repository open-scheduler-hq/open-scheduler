"""The service's `WorkspaceRead` (M8 spec §2.3): a rule's view of the booking's workspace, read inside the write's
transaction. One is made per write and shared by its checks (a series' occurrences), so the tree, the resource types,
the resources and users' groups are read once each; bookings are read per call, at most `limit` of them."""

import logging
import uuid
from collections.abc import Collection, Mapping, Sequence
from datetime import datetime

from sqlalchemy import select

from ..engine import ACTIVE_STATUSES, Allocation, Blocks, BookingSpec, BookingStatus, OnConflict
from ..plugins.read import ReadLimitExceeded, ReadNode, ReadResource, ReadResourceType
from ..storage.models import Booking, BookingResource, BookingType, Resource, ResourceType, WorkspaceNode
from ..storage.tenant import OSSession
from .context import Context, field_defs
from .users import lookup_user, users_known

__all__ = ["SessionRead"]

_log = logging.getLogger("open_scheduler.service")


def _id(value: uuid.UUID | None) -> str | None:
    return None if value is None else str(value)


class SessionRead:
    """`WorkspaceRead` over a write's session."""

    def __init__(self, ctx: Context, s: OSSession, workspace_id: uuid.UUID) -> None:
        self._ctx = ctx
        self._s = s
        self._workspace_id = workspace_id
        self._nodes: list[ReadNode] | None = None
        self._types: dict[str, ReadResourceType] | None = None
        self._resources: dict[str, ReadResource | None] = {}
        self._groups: dict[str, tuple[str, ...]] = {}

    @property
    def workspace_id(self) -> str:
        return str(self._workspace_id)

    @property
    def limit(self) -> int:
        return self._ctx.rule_read_limit

    def _load_nodes(self) -> list[ReadNode]:
        rows = self._s.scalars(
            select(WorkspaceNode)
            .where(WorkspaceNode.workspace_id == self._workspace_id)
            .order_by(WorkspaceNode.position, WorkspaceNode.id)
        ).all()
        nodes = {row.id: row for row in rows}
        ordered: list[ReadNode] = []
        placed: set[uuid.UUID] = set()

        def place(row: WorkspaceNode) -> None:  # parents first
            if row.id in placed:
                return
            placed.add(row.id)
            parent = nodes.get(row.parent_id) if row.parent_id is not None else None
            if parent is not None:
                place(parent)
            ordered.append(ReadNode(str(row.id), _id(row.parent_id), row.label, _id(row.resource_id)))

        for row in rows:
            place(row)
        return ordered

    def nodes(self) -> Sequence[ReadNode]:
        if self._nodes is None:
            self._nodes = self._load_nodes()
        return self._nodes

    def resources(self, ids: Collection[str]) -> Mapping[str, ReadResource]:
        in_tree = {n.resource_id for n in self.nodes() if n.resource_id is not None}
        wanted = {id for id in ids if id in in_tree and id not in self._resources}
        if wanted:
            rows = self._s.scalars(select(Resource).where(Resource.id.in_([uuid.UUID(id) for id in wanted])))
            for row in rows:
                self._resources[str(row.id)] = ReadResource(
                    id=str(row.id),
                    resource_type_id=str(row.resource_type_id),
                    capacity=row.capacity,
                    calendar_id=_id(row.calendar_id),
                    user_id=row.user_id,
                    fields=dict(row.fields),
                    name=row.name,
                )
            for id in wanted:
                self._resources.setdefault(id, None)
        found = {id: self._resources.get(id) for id in ids}
        return {id: resource for id, resource in found.items() if resource is not None}

    def resource_types(self) -> Mapping[str, ReadResourceType]:
        if self._types is None:
            self._types = {
                str(t.id): ReadResourceType(str(t.id), t.name, tuple(field_defs(t.field_defs)))
                for t in self._s.scalars(select(ResourceType).order_by(ResourceType.id))
            }
        return self._types

    def bookings(
        self,
        start: datetime,
        end: datetime,
        *,
        resource_ids: Collection[str] | None = None,
        booking_type_ids: Collection[str] | None = None,
    ) -> Sequence[BookingSpec]:
        query = (
            select(Booking, BookingType)
            .join(BookingType, BookingType.id == Booking.booking_type_id)
            .where(
                Booking.workspace_id == self._workspace_id,
                Booking.status.in_([status.value for status in ACTIVE_STATUSES]),
                Booking.start_at < end,
                Booking.end_at > start,
            )
            .order_by(Booking.start_at, Booking.id)
        )
        if resource_ids is not None:
            on = select(BookingResource.booking_id).where(
                BookingResource.resource_id.in_([uuid.UUID(id) for id in resource_ids])
            )
            query = query.where(Booking.id.in_(on))
        if booking_type_ids is not None:
            query = query.where(Booking.booking_type_id.in_([uuid.UUID(id) for id in booking_type_ids]))
        rows = self._s.execute(query.limit(self.limit + 1)).all()
        if len(rows) > self.limit:
            raise ReadLimitExceeded(self.limit)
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

    def user_groups(self, user_id: str) -> tuple[str, ...]:
        if user_id == self._ctx.user.id:
            return tuple(self._ctx.user.groups)
        if user_id not in self._groups:
            self._groups[user_id] = self._lookup_groups(user_id)
        return self._groups[user_id]

    def _lookup_groups(self, user_id: str) -> tuple[str, ...]:
        hooks = self._ctx.hooks
        if hooks is None or not users_known(hooks):
            return ()
        try:
            user = lookup_user(hooks, self._ctx.tenant_id, user_id)
        except Exception:
            _log.exception(
                "the host's get_user(%r, %r) failed; the user has no groups here", self._ctx.tenant_id, user_id
            )
            return ()
        return () if user is None else tuple(user.groups)
