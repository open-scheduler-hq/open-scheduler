"""Approval substitutes (M8 spec §3.3): who approves for whom while they're away."""

import uuid

from fastapi import Response

from ...schemas import ApprovalSubstituteIn, ApprovalSubstituteOut, ApprovalSubstitutePage, UserId
from ..routing import Cursor, Limit, Session, make_router, no_content, problems

__all__ = ["approval_substitutes"]

approval_substitutes = make_router("approval substitutes")


@approval_substitutes.get("/approval-substitutes", responses=problems())
def list_approval_substitutes(
    s: Session,
    limit: Limit = 100,
    cursor: Cursor = None,
    user: UserId | None = None,
    workspace_id: uuid.UUID | None = None,
) -> ApprovalSubstitutePage:
    """The rows naming the caller, on either side; with `user`, that user's rows the caller may manage (403 when
    they may manage none). `users` names both sides of each row."""
    return s.approval_substitutes.list(user=user, workspace_id=workspace_id, limit=limit, cursor=cursor)


@approval_substitutes.post("/approval-substitutes", status_code=201, responses=problems(415))
def create_approval_substitute(s: Session, body: ApprovalSubstituteIn) -> ApprovalSubstituteOut:
    """A row for `user_id` (default: the caller): one's own, or, for another user, with `workspace.admin` and
    `booking.approve` in its workspace, or `tenant.admin` for a row without one. 422 `substitute.self`,
    `substitute.too_long` (over 365 days) and `substitute.no_view` (the substitute can't view the workspace)."""
    return s.approval_substitutes.create(body)


@approval_substitutes.delete(
    "/approval-substitutes/{approval_substitute_id}", status_code=204, response_class=Response, responses=problems()
)
def delete_approval_substitute(s: Session, approval_substitute_id: uuid.UUID) -> Response:
    """By the row's user, its substitute (declining the duty), or someone who may manage it."""
    s.approval_substitutes.delete(approval_substitute_id)
    return no_content()
