"""Plain, immutable inputs of the rules engine. No database, no web code."""

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from enum import StrEnum

__all__ = ["Allocation", "Blocks", "BookingSpec", "OnConflict"]


class Blocks(StrEnum):
    """Where a booking type's bookings count (spec §3.2)."""

    EVERYWHERE = "everywhere"
    SHARED = "shared"
    WORKSPACE = "workspace"


class OnConflict(StrEnum):
    """What happens when a booking would push a resource over its capacity (spec §3.3)."""

    REJECT = "reject"
    WARN = "warn"


@dataclass(frozen=True, slots=True)
class Allocation:
    """One resource of a booking. `amount` None means the resource's full capacity."""

    resource_id: str
    amount: Decimal | None = None


@dataclass(frozen=True, slots=True)
class BookingSpec:
    """A booking as the engine sees it: `[start, end)` in UTC, with its type's rules resolved, its type and creator."""

    id: str
    workspace_id: str
    blocks: Blocks
    on_conflict: OnConflict
    start: datetime
    end: datetime
    allocations: tuple[Allocation, ...]
    booking_type_id: str = ""
    created_by: str | None = None

    def amount_on(self, resource_id: str, capacity: Decimal) -> Decimal:
        """The amount this booking uses of `resource_id` (0 if it doesn't use it)."""
        for allocation in self.allocations:
            if allocation.resource_id == resource_id:
                return capacity if allocation.amount is None else allocation.amount
        return Decimal(0)
