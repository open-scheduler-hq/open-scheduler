"""The built-in capacity and conflict check, registered through the same hook as any plugin (spec §4.8)."""

from .. import __version__
from ..engine import check_capacity
from .spec import BookingCheck, Finding, hookimpl

OPEN_SCHEDULER_REQUIRES = f"=={__version__}"


@hookimpl(tryfirst=True)
def validate_booking(check: BookingCheck) -> list[Finding]:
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
        for overflow in check_capacity(check.candidate, check.existing, check.capacities)
    ]
