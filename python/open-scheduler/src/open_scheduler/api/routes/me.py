"""The current user (M5 spec §3.1), so a UI can say who is signed in and offer what they may do."""

from ...schemas import MeOut
from ..routing import Session, make_router, problems

__all__ = ["me"]

me = make_router("users")


@me.get("/me", responses=problems())
def get_me(s: Session) -> MeOut:
    """Who the user is, as the host gives them, and whether they may administer the tenant (`tenant.admin`). What they
    may do in each workspace is in `GET /v1/workspaces?include=actions`."""
    return s.me()
