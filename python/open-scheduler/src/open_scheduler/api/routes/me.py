"""The current user (M5 spec §3.1), so a UI can say who is signed in and offer what they may do."""

import uuid

from ...schemas import MeOut
from ..routing import Session, make_router, problems

__all__ = ["me"]

me = make_router("users")


@me.get("/me", responses=problems())
def get_me(s: Session, workspace_id: uuid.UUID | None = None) -> MeOut:
    """Who the user is, as the host gives them, and whether they may administer the tenant (`tenant.admin`). What they
    may do in each workspace is in `GET /v1/workspaces?include=actions`. With `workspace_id`, `permissions` lists their
    permissions there from their roles, a hint for what to show (the host's hook decides each request); 404 for a
    workspace they may not view."""
    return s.me(workspace_id)
