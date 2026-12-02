"""Hook definitions. Experimental during 0.x: hooks may change between minor versions (spec §4.8)."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from decimal import Decimal

import pluggy

from ..engine import BookingSpec

__all__ = ["PROJECT", "Finding", "HookSpec", "hookimpl", "hookspec"]

PROJECT = "open_scheduler"
hookspec = pluggy.HookspecMarker(PROJECT)
hookimpl = pluggy.HookimplMarker(PROJECT)


@dataclass(frozen=True, slots=True)
class Finding:
    """A rule's verdict on a booking: `reject` findings stop the save (409), the others become warnings."""

    code: str
    reject: bool
    params: Mapping[str, object] = field(default_factory=dict[str, object])


class HookSpec:
    @hookspec
    def validate_booking(  # pyright: ignore[reportUnusedParameter]
        self,
        candidate: BookingSpec,
        existing: Sequence[BookingSpec],
        capacities: Mapping[str, Decimal],
    ) -> list[Finding]:
        """Check a booking about to be saved.

        `candidate` is the booking as it would be saved; `existing` holds the bookings that overlap it on any of its
        resources (including the candidate's stored version on an update); `capacities` maps every resource id of the
        candidate to its capacity. Return conflicts (`reject=True`) and warnings; an empty list means no objection.
        """
        raise NotImplementedError
