"""The facts of bookings' and series' events (M3 spec §5.1): what reading the log and the live stream need to filter
an event without another query, before and after the change. They're internal and never leave the server."""

import uuid
from collections.abc import Iterable, Mapping
from dataclasses import replace
from typing import Any

from sqlalchemy import select

from ..engine.approval import approver_fields, field_principals, named, referenced_ids, stages_of
from ..hooks import BookingFacts, reserved_user_id
from ..schemas import BookingOut, SeriesOut
from ..storage.models import Booking, BookingSeries, BookingType, Resource, ResourceType, Workspace
from ..storage.tenant import OSSession
from . import access
from .context import EVENT_FACTS_KEY, field_defs

__all__ = ["asked", "facts", "of_booking", "of_series", "pair"]

_CACHE = EVENT_FACTS_KEY  # dropped by the context after a joined call that changed something
Facts = dict[str, Any]


def facts(s: OSSession, booking_type: BookingType, resource_ids: Iterable[uuid.UUID]) -> Facts:
    """A booking's or a series' facts: its resources; its type's `blocks`, `privacy`, private label, private fields'
    keys, name and color; the users its resources are, and those that are people without one (`unlinked`, only when
    there are any); its workspace's name (the last three name it in another workspace's timeline); its type's approval
    stages, each with its permission, or the users and groups its field names on these resources. Computed once per
    type and resources in a write, which never changes them; the same object may be returned again, so it's never
    changed."""
    ids = list(dict.fromkeys(resource_ids))
    cache: dict[tuple[uuid.UUID, tuple[uuid.UUID, ...]], Facts] = s.info.setdefault(_CACHE, {})
    key = (booking_type.id, tuple(ids))
    if key not in cache:
        users = access.users_of(s, ids)
        unlinked = access.unlinked_people(s, [id for id in ids if id not in users])
        workspace = s.get(Workspace, booking_type.workspace_id)
        found: Facts = {
            "resources": [str(id) for id in ids],
            "blocks": booking_type.blocks,
            "privacy": booking_type.privacy,
            "handover": booking_type.handover,
            "label": booking_type.private_label,
            "private_keys": sorted({d.key for d in field_defs(booking_type.field_defs) if d.private}),
            "users": {str(id): users[id] for id in ids if id in users},
            "type_name": booking_type.name,
            "type_color": booking_type.color,
            "workspace_name": workspace.name if workspace is not None else "",
            "stages": _stages(s, booking_type, ids),
        }
        if unlinked:  # a booking on a person without a user is nobody's own (M3 spec §2.3)
            found["unlinked"] = [str(id) for id in ids if id in unlinked]
        cache[key] = found
    return cache[key]


def _stages(s: OSSession, booking_type: BookingType, ids: list[uuid.UUID]) -> list[dict[str, Any]]:
    """The type's stages as they count now: a permission stage with its permission, a field stage with the users and
    groups the field names on the resources, before taking out the people involved (they differ by booking)."""
    if booking_type.approval != "required":
        return []
    stages = stages_of(booking_type.approval_stages, booking_type.approval)
    keys = {stage.field for stage in stages if stage.field is not None}
    fields: dict[uuid.UUID, Mapping[str, Any]] = {}
    if keys and ids:
        rows = s.execute(
            select(Resource.id, Resource.fields, ResourceType.field_defs)
            .join(ResourceType, ResourceType.id == Resource.resource_type_id)
            .where(Resource.id.in_(ids))
        )
        fields = {id: approver_fields(values, defs) for id, values, defs in rows}
    refs = referenced_ids((fields.get(id) or {}).get(key) for id in ids for key in keys)
    referenced = access.users_of(s, refs)  # a `resource` value approves through its resource's user (M10 spec §3.5)
    found: list[dict[str, Any]] = []
    for stage in stages:
        if stage.field is None:
            found.append({"key": stage.key, "permission": stage.permission})
            continue
        values = [(fields.get(id) or {}).get(stage.field) for id in ids]
        users, groups = field_principals(values)
        users |= {
            user for ref in referenced_ids(values) if (user := referenced.get(ref)) and not reserved_user_id(user)
        }
        found.append({"key": stage.key, "users": sorted(users), "groups": sorted(groups)})
    return found


def asked(
    user_id: str, target: BookingOut | SeriesOut, known: Mapping[str, Any], groups: Iterable[str] = ()
) -> BookingFacts:
    """What the user was to the booking or series when the event happened, from its facts (`known`), as the hook is
    asked about it (M3 spec §5.3, §6.3), with the stage facts `stages.stage_facts` would give from the rows. `groups`:
    the user's. Substitution isn't part of it: it's about now, not then."""
    users: Mapping[str, str] = known["users"]
    listed = list(dict.fromkeys(users[id] for id in known["resources"] if id in users))
    private = known["privacy"] == "private"
    handover_self = known.get("handover") == "self"  # facts logged before M8 part D have none
    unlinked = bool(known.get("unlinked"))  # facts logged before M10's fixes have none
    base = access.booking_facts(
        user_id,
        target.booked_for,
        target.created_by,
        listed,
        private=private,
        handover_self=handover_self,
        unlinked=unlinked,
    )
    stages: list[Mapping[str, Any]] = known.get("stages", [])
    involved = {target.created_by, target.booked_for, *listed}
    mine = tuple(groups)

    def current(stage: Mapping[str, Any]) -> tuple[frozenset[str], frozenset[str]]:
        return frozenset(stage["users"]) - involved, frozenset(stage["groups"])

    if target.approval_stage is None or not stages:
        names = [current(stage) for stage in stages if "users" in stage]
        approver = not base.involved and any(named(u, g, user_id, mine) for u, g in names)
        return replace(base, stage_approver=approver, stage_permission="booking.approve")
    stage = next((stage for stage in stages if stage["key"] == target.approval_stage), stages[0])
    if "users" not in stage:
        return replace(base, stage_approver=False, stage_permission=stage["permission"])
    found, named_groups = current(stage)
    if not found and not named_groups:
        return replace(base, stage_approver=False, stage_permission="booking.approve")
    approver = not base.involved and named(found, named_groups, user_id, mine)
    return replace(base, stage_approver=approver, stage_permission=None)


def pair(before: Facts | None, after: Facts | None, *, on_behalf_of: str | None = None) -> dict[str, Any]:
    """An event's facts: the subject's before the change (None: it's new) and after it (None: it's gone), and, for
    an approval or decline by a substitute, whom they acted for."""
    found: dict[str, Any] = {"before": before, "after": after}
    if on_behalf_of is not None:
        found["on_behalf_of"] = on_behalf_of
    return found


def of_booking(s: OSSession, booking: Booking) -> Facts:
    """A stored booking's facts, read before the write changes its type or resources."""
    return facts(s, booking.booking_type, [a.resource_id for a in booking.allocations])


def of_series(s: OSSession, series: BookingSeries) -> Facts:
    """A stored series' facts: its template's type and resources."""
    return facts(s, series.booking_type, [a.resource_id for a in series.allocations])
