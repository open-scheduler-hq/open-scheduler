"""Removing a user (M6 spec §2.5, M7 spec §3.6): a tenant admin purges what the library keeps of one, e.g. when they
leave, and makes the host forget them."""

from typing import Annotated

from fastapi import Query, Response

from ...errors import NotFound
from ..routing import Session, make_router, no_content, problems

__all__ = ["users"]

users = make_router("users")

UserId = Annotated[str, Query(min_length=1, max_length=255, description="The user's id, as the host gives it.")]


@users.delete("/users", status_code=204, responses=problems(409))
def forget_user(s: Session, id: UserId) -> Response:
    """Remove the user `id` from the tenant (M7 spec §3.6): first what the library keeps of them (their role
    assignments, their place among notices' recipients, their calendar feeds, which are deleted, and what other
    plugins keep), then, through the host's `forget_user`, what the host remembers, such as the users an engine has
    seen in tokens (M6 spec §2.5). Their bookings, the event log, quotas and resources stay. `tenant.admin`, and
    `role.assign` on each of their assignments: one the caller couldn't unassign is a 403, and leaving no tenant-wide
    admin assignment a 409 `role_assignment.last_admin`, both with nothing removed. 404 `user.not_found` when nothing
    was purged and the host doesn't know them, or keeps no users."""
    report = s.purge_user(id)
    purged = report.role_assignments or report.notices or any(report.plugins.values())
    try:
        s.forget_user(id)
    except NotFound:
        if not purged:
            raise
    return no_content()
