"""The facts of bookings' and series' events (M3 spec §5.1): what reading the log and the live stream need to filter
an event without another query, before and after the change. They're internal and never leave the server."""

import uuid
from collections.abc import Iterable, Mapping
from typing import Any

from ..hooks import BookingFacts
from ..schemas import BookingOut, SeriesOut
from ..storage.models import Booking, BookingSeries, BookingType, Workspace
from ..storage.tenant import OSSession
from . import access
from .context import EVENT_FACTS_KEY, field_defs

__all__ = ["asked", "facts", "of_booking", "of_series", "pair"]

_CACHE = EVENT_FACTS_KEY  # dropped by the context after a joined call that changed something
Facts = dict[str, Any]


def facts(s: OSSession, booking_type: BookingType, resource_ids: Iterable[uuid.UUID]) -> Facts:
    """A booking's or a series' facts: its resources; its type's `blocks`, `privacy`, private label, private fields'
    keys, name and color; the users its resources are; its workspace's name (the last three name it in another
    workspace's timeline). Computed once per type and resources in a write, which never changes them; the same
    object may be returned again, so it's never changed."""
    ids = list(dict.fromkeys(resource_ids))
    cache: dict[tuple[uuid.UUID, tuple[uuid.UUID, ...]], Facts] = s.info.setdefault(_CACHE, {})
    key = (booking_type.id, tuple(ids))
    if key not in cache:
        users = access.users_of(s, ids)
        workspace = s.get(Workspace, booking_type.workspace_id)
        cache[key] = {
            "resources": [str(id) for id in ids],
            "blocks": booking_type.blocks,
            "privacy": booking_type.privacy,
            "label": booking_type.private_label,
            "private_keys": sorted({d.key for d in field_defs(booking_type.field_defs) if d.private}),
            "users": {str(id): users[id] for id in ids if id in users},
            "type_name": booking_type.name,
            "type_color": booking_type.color,
            "workspace_name": workspace.name if workspace is not None else "",
        }
    return cache[key]


def asked(user_id: str, target: BookingOut | SeriesOut, known: Mapping[str, Any]) -> BookingFacts:
    """What the user was to the booking or series when the event happened, from its facts (`known`), as the hook is
    asked about it (M3 spec §5.3, §6.3)."""
    users: Mapping[str, str] = known["users"]
    listed = list(dict.fromkeys(users[id] for id in known["resources"] if id in users))
    private = known["privacy"] == "private"
    return access.booking_facts(user_id, target.booked_for, target.created_by, listed, private=private)


def pair(before: Facts | None, after: Facts | None) -> dict[str, Facts | None]:
    """An event's facts: the subject's before the change (None: it's new) and after it (None: it's gone)."""
    return {"before": before, "after": after}


def of_booking(s: OSSession, booking: Booking) -> Facts:
    """A stored booking's facts, read before the write changes its type or resources."""
    return facts(s, booking.booking_type, [a.resource_id for a in booking.allocations])


def of_series(s: OSSession, series: BookingSeries) -> Facts:
    """A stored series' facts: its template's type and resources."""
    return facts(s, series.booking_type, [a.resource_id for a in series.allocations])
