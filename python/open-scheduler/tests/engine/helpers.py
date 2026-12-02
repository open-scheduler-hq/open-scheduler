"""Small builders for engine tests: times are minutes after a fixed UTC base."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal

from open_scheduler.engine import Allocation, Blocks, BookingSpec, OnConflict

BASE = datetime(2026, 12, 14, tzinfo=UTC)


def t(minute: int) -> datetime:
    return BASE + timedelta(minutes=minute)


def booking(
    id: str,
    start: int,
    end: int,
    *resources: str | tuple[str, str | int | float | None],
    workspace: str = "w1",
    blocks: Blocks = Blocks.SHARED,
    on_conflict: OnConflict = OnConflict.REJECT,
) -> BookingSpec:
    """`resources` are resource ids (full capacity) or (resource id, amount) pairs; amount None = full capacity."""
    allocations: list[Allocation] = []
    for item in resources:
        if isinstance(item, tuple):
            resource_id, amount = item
            allocations.append(Allocation(resource_id, None if amount is None else Decimal(str(amount))))
        else:
            allocations.append(Allocation(item, None))
    return BookingSpec(
        id=id,
        workspace_id=workspace,
        blocks=blocks,
        on_conflict=on_conflict,
        start=t(start),
        end=t(end),
        allocations=tuple(allocations),
    )


def caps(**capacities: int | float | str) -> dict[str, Decimal]:
    return {key: Decimal(str(value)) for key, value in capacities.items()}
