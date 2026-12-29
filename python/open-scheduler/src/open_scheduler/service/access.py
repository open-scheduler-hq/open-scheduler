"""Who a booking is for and what a user is to it (M3 spec §2), and the user's permissions from their role
assignments (§3): the users a booking's resources are, its default `booked_for`, how `booked_for` follows the row when
the resources change, the facts the authorize hook gets, and the permissions per workspace."""

import uuid
from collections.abc import Iterable, Mapping, Sequence

from sqlalchemy import and_, or_, select

from ..hooks import BookingFacts, User
from ..storage.models import BookingType, Resource, ResourceType, Role, RoleAssignment
from ..storage.tenant import OSSession
from .batches import in_batches

__all__ = [
    "Assignments",
    "booking_facts",
    "default_booked_for",
    "followed_booked_for",
    "load_assignments",
    "people_types",
    "permissions_from",
    "unlinked_people",
    "users_in",
    "users_of",
]

# A user's role assignments as (workspace, permissions); workspace None is tenant-wide.
Assignments = list[tuple[uuid.UUID | None, frozenset[str]]]


def users_of(s: OSSession, resource_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, str]:
    """The user each of these resources is, for those that are users."""
    found: dict[uuid.UUID, str] = {}
    for ids in in_batches(resource_ids):
        rows = select(Resource.id, Resource.user_id).where(Resource.id.in_(ids), Resource.user_id.is_not(None))
        found |= {id: user for id, user in s.execute(rows) if user is not None}
    return found


def unlinked_people(s: OSSession, resource_ids: Iterable[uuid.UUID]) -> set[uuid.UUID]:
    """Those of these resources that are people without a user: rows of a type whose rows are people (`people`) that
    aren't linked to one. Each is someone else, whoever asks (M3 spec §2.3)."""
    ids = list(dict.fromkeys(resource_ids))
    if not ids:
        return set()
    found = s.scalars(
        select(Resource.id)
        .join(ResourceType, ResourceType.id == Resource.resource_type_id)
        .where(Resource.id.in_(ids), Resource.user_id.is_(None), ResourceType.people.is_(True))
    )
    return set(found)


def people_types(s: OSSession, type_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, bool]:
    """Whether each of these resource types holds people (`people`), for those that exist."""
    ids = list(dict.fromkeys(type_ids))
    if not ids:
        return {}
    return {
        id: people
        for id, people in s.execute(select(ResourceType.id, ResourceType.people).where(ResourceType.id.in_(ids)))
    }


def users_in(resource_ids: Iterable[uuid.UUID], users: Mapping[uuid.UUID, str]) -> list[str]:
    """The distinct users of a booking's resources, in allocation order."""
    return list(dict.fromkeys(users[id] for id in resource_ids if id in users))


def default_booked_for(s: OSSession, resource_ids: Iterable[uuid.UUID], creator: str | None) -> str | None:
    """Whom a new booking on these resources is for (M3 spec §2.2): the user of the only one that is a user; nobody when
    none is and one is a person without a user, who isn't its creator; else, or with several users, its creator."""
    ids = list(resource_ids)
    users = users_in(ids, users_of(s, ids))
    if len(users) == 1:
        return users[0]
    return None if not users and unlinked_people(s, ids) else creator


def followed_booked_for(
    stored: str | None, before: Iterable[uuid.UUID], after: Iterable[uuid.UUID], users: Mapping[uuid.UUID, str]
) -> str | None:
    """`booked_for` after the resources change from `before` to `after` and `booked_for` isn't sent (M3 spec §2.2):

    - stored for the user of the only user resource before: the user of the only one after it, if there is exactly one;
      nobody, when it moved to a resource that is nobody's user (a colleague without an account), so the first person
      can't read the other's as their own;
    - stored for nobody, on no user's resource: the user of the only one after it, if there is exactly one;
    - otherwise the stored one."""
    before, after = list(before), list(after)
    were, are = users_in(before, users), users_in(after, users)
    follows = were == [stored] if stored is not None else not were
    if not follows:
        return stored
    if len(are) == 1:
        return are[0]
    moved = any(id not in before for id in after)
    return None if not are and moved else stored


def booking_facts(
    user_id: str,
    booked_for: str | None,
    created_by: str | None,
    users: Sequence[str],
    *,
    private: bool = False,
    handover_self: bool = False,
    unlinked: bool = False,
) -> BookingFacts:
    """What `user_id` is to a booking (M3 spec §2.3); `users`: the users its resources are; `private`: whether its
    type is private (§4.1); `handover_self`: whether its type says `handover: "self"` (M8 spec §5.1); `unlinked`:
    whether one of its resources is a person without a user, someone else, so it's nobody's own."""
    own = booked_for == user_id and not unlinked and all(user == user_id for user in users)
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
