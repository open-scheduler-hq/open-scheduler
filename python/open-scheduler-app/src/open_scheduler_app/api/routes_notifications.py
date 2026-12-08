"""A member's notification preferences in the request's organization (M7 spec §8.4; part E plan, decision 27)."""

import uuid

from fastapi import APIRouter

from ..preferences import store, table
from ..storage import reading, writing
from .deps import OrgMember, State, user_id
from .schemas import PreferencesIn, PreferencesOut

__all__ = ["notification_routes"]

notification_routes = APIRouter(prefix="/v1", tags=["notifications"])


def _organization(caller: OrgMember) -> uuid.UUID:
    assert caller.organization_id is not None  # OrgMember
    return caller.organization_id


@notification_routes.get("/me/notifications")
def get_notifications(state: State, caller: OrgMember) -> PreferencesOut:
    """Every channel (`inbox`, `email.email` while the installation sends email, the plugins' own), and for every
    kind of notice whether you get it through each, here."""
    with reading(state.database) as s:
        return table(s, state, _organization(caller), user_id(caller))


@notification_routes.put("/me/notifications")
def put_notifications(body: PreferencesIn, state: State, caller: OrgMember) -> PreferencesOut:
    """Switch channels on or off for kinds of notice, here; the settings left out stay. 422 for a kind or a channel
    there's no such of."""
    with writing(state.database) as s:
        store(s, state, _organization(caller), user_id(caller), body.settings)
    with reading(state.database) as s:
        return table(s, state, _organization(caller), user_id(caller))
