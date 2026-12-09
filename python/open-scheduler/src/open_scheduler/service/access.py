"""Who a booking is for and what a user is to it (M3 spec §2), and the user's permissions from their role
assignments (§3): the users a booking's resources are, its default `booked_for`, how `booked_for` follows the row when
the resources change, the facts the authorize hook gets, and the permissions per workspace."""

import uuid
from collections.abc import Iterable, Mapping, Sequence

from sqlalchemy import and_, or_, select

from ..hooks import BookingFacts, User
from ..storage.models import BookingType, Resource, Role, RoleAssignment
from ..storage.tenant import OSSession

__all__ = [
    "Assignments",
    "booking_facts",
    "default_booked_for",
    "followed_booked_for",
    "load_assignments",
    "permissions_from",
    "users_in",
    "users_of",
]

# A user's role assignments as (workspace, permissions); workspace None is tenant-wide.
Assignments = list[tuple[uuid.UUID | None, frozenset[str]]]


def users_of(s: OSSession, resource_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, str]:
    """The user each of these resources is, for those that are users."""
    ids = list(dict.fromkeys(resource_ids))
    if not ids:
        return {}
    rows = s.execute(select(Resource.id, Resource.user_id).where(Resource.id.in_(ids), Resource.user_id.is_not(None)))
    return {id: user for id, user in rows if user is not None}


def users_in(resource_ids: Iterable[uuid.UUID], users: Mapping[uuid.UUID, str]) -> list[str]:
    """The distinct users of a booking's resources, in allocation order."""
    return list(dict.fromkeys(users[id] for id in resource_ids if id in users))


def default_booked_for(users: Sequence[str], creator: str | None) -> str | None:
    """A new booking is for the user of its only resource that is a user; without one, or with several, for its
    creator."""
    return users[0] if len(users) == 1 else creator


def followed_booked_for(stored: str | None, before: Sequence[str], after: Sequence[str]) -> str | None:
    """`booked_for` after the resources change and `booked_for` isn't sent: when the stored one is the user of the only
    user resource before the change, the user of the only one after it, if there is exactly one; otherwise the stored
    one."""
    if len(before) == 1 and stored == before[0] and len(after) == 1:
        return after[0]
    return stored


def booking_facts(
    user_id: str,
    booked_for: str | None,
    created_by: str | None,
    users: Sequence[str],
    *,
    private: bool = False,
    handover_self: bool = False,
) -> BookingFacts:
    """What `user_id` is to a booking (M3 spec §2.3); `users`: the users its resources are; `private`: whether its
    type is private (§4.1); `handover_self`: whether its type says `handover: "self"` (M8 spec §5.1)."""
    own = booked_for == user_id and all(user == user_id for user in users)
    involved = user_id in (created_by, booked_for) or user_id in users
    return BookingFacts(own=own, involved=involved, private=private, handover_self=handover_self)


def self_handover_types(s: OSSession, type_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, bool]:
    """Whether each of these booking types lets the person a booking is for hand it over (`handover: "self"`)."""
    ids = list(dict.fromkeys(type_ids))
    if not ids:
        return {}
    rows = s.execute(select(BookingType.id, BookingType.handover).where(BookingType.id.in_(ids)))
    return {id: handover == "self" for id, handover in rows}


def private_types(s: OSSession, type_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, bool]:
    """Whether each of these booking types is private, for those that exist."""
    ids = list(dict.fromkeys(type_ids))
    if not ids:
        return {}
    rows = s.execute(select(BookingType.id, BookingType.privacy).where(BookingType.id.in_(ids)))
    return {id: privacy == "private" for id, privacy in rows}


def permissions_from(
    assignments: Sequence[tuple[uuid.UUID | None, frozenset[str]]], workspace_id: uuid.UUID | None
) -> frozenset[str]:
    """The permissions in a workspace: every tenant-wide assignment's and that workspace's; with `workspace_id` None,
    the tenant-wide ones only (M3 spec §3.2)."""
    found: set[str] = set()
    for scope, permissions in assignments:
        if scope is None or scope == workspace_id:
            found |= permissions
    return frozenset(found)


def load_assignments(s: OSSession, user: User) -> Assignments:
    """The role assignments that name the user, one of their groups, or everyone, with their roles' permissions."""
    principal = or_(
        and_(RoleAssignment.principal_kind == "user", RoleAssignment.principal_id == user.id),
        RoleAssignment.principal_kind == "everyone",
    )
    if user.groups:
        named = and_(RoleAssignment.principal_kind == "group", RoleAssignment.principal_id.in_(user.groups))
        principal = or_(principal, named)
    rows = s.execute(
        select(RoleAssignment.workspace_id, Role.permissions)
        .join(Role, Role.id == RoleAssignment.role_id)
        .where(principal)
    )
    return [(workspace_id, frozenset(permissions)) for workspace_id, permissions in rows]
