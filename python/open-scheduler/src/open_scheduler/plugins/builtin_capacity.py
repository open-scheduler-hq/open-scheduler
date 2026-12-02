"""The built-in capacity and conflict check, registered through the same hook as any plugin (spec §4.8)."""

from collections.abc import Mapping, Sequence
from decimal import Decimal

from .. import __version__
from ..engine import BookingSpec, check_capacity
from .spec import Finding, hookimpl

OPEN_SCHEDULER_REQUIRES = f"=={__version__}"


@hookimpl(tryfirst=True)
def validate_booking(
    candidate: BookingSpec, existing: Sequence[BookingSpec], capacities: Mapping[str, Decimal]
) -> list[Finding]:
    return [
        Finding(
            "booking.conflict" if overflow.reject else "booking.over_capacity",
            reject=overflow.reject,
            params={
                "resource_id": overflow.resource_id,
                "start": overflow.start,
                "end": overflow.end,
                "load": overflow.peak_load,
                "capacity": overflow.capacity,
                "involved_ids": sorted(overflow.involved_ids),
            },
        )
        for overflow in check_capacity(candidate, existing, capacities)
    ]
