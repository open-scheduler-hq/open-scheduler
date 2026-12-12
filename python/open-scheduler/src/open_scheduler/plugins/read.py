"""What a rule may read beyond the booking it checks (M8 spec §2.3): a read-only view of the booking's workspace,
`RuleCheck.read`. The service makes one per write (`service.rule_read.SessionRead`), inside the write's transaction,
so a rule sees what the write sees; ids are strings, as in `BookingSpec`. Experimental during 0.x."""

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal
from typing import Protocol, runtime_checkable

from ..engine.fields import FieldDef
from ..engine.types import BookingSpec

__all__ = ["ReadLimitExceeded", "ReadNode", "ReadResource", "ReadResourceType", "WorkspaceRead"]


@dataclass(frozen=True, slots=True)
class ReadResource:
    """A resource of the workspace's tree: its type, capacity, calendar, the user it is, every field value, and its
    name."""

    id: str
    resource_type_id: str
    capacity: Decimal
    calendar_id: str | None
    user_id: str | None
    fields: Mapping[str, object] = field(default_factory=dict[str, object])
    name: str = ""


@dataclass(frozen=True, slots=True)
class ReadResourceType:
    """A resource type of the tenant, with its field definitions."""

    id: str
    name: str
    field_defs: tuple[FieldDef, ...] = ()


@dataclass(frozen=True, slots=True)
class ReadNode:
    """A node of the workspace's tree: a group (`label`, no resource) or a resource's place."""

    id: str
    parent_id: str | None
    label: str | None
    resource_id: str | None


class ReadLimitExceeded(Exception):
    """A read would give more than the view's `limit` rows. Uncaught, the rule gets `rule.read_limit`."""

    def __init__(self, limit: int) -> None:
        super().__init__(f"a rule's read would give more than {limit} rows")
        self.limit = limit


@runtime_checkable
class WorkspaceRead(Protocol):
    """The booking's workspace, read-only, as the write sees it."""

    @property
    def workspace_id(self) -> str: ...

    def nodes(self) -> Sequence[ReadNode]:
        """The workspace's tree, every node, parents before children."""
        ...

    def resources(self, ids: Collection[str]) -> Mapping[str, ReadResource]:
        """The resources among `ids` that are in the workspace's tree, by id."""
        ...

    def resource_types(self) -> Mapping[str, ReadResourceType]:
        """The tenant's resource types, by id."""
        ...

    def bookings(
        self,
        start: datetime,
        end: datetime,
        *,
        resource_ids: Collection[str] | None = None,
        booking_type_ids: Collection[str] | None = None,
    ) -> Sequence[BookingSpec]:
        """The workspace's active (requested or confirmed) bookings overlapping `[start, end)`, on one of
        `resource_ids` and of one of `booking_type_ids` when given. `ReadLimitExceeded` past the view's limit."""
        ...

    def user_groups(self, user_id: str) -> tuple[str, ...]:
        """The groups of the user: the caller's own, else as the host's `get_user` gives them; none when the host
        doesn't know them or can't say."""
        ...
