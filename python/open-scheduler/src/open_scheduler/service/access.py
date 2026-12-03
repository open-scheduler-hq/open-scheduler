"""Who a booking is for (M3 spec §2.2): the users a booking's resources are, its default `booked_for`, and how
`booked_for` follows the row when the resources change."""

import uuid
from collections.abc import Iterable, Mapping, Sequence

from sqlalchemy import select

from ..storage.models import Resource
from ..storage.tenant import OSSession

__all__ = ["default_booked_for", "followed_booked_for", "users_in", "users_of"]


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
