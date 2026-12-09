"""Approval substitutes (M8 spec §3.3; part B plan, decisions 11, 15, 24): rows naming who approves for whom, in which
workspace (or all of them), on which days. Who manages a row is asked through `substitute.manage`, with the row as its
target; the row's substitute may also delete it, to decline the duty. Creating and deleting are events, without the
row's note (it may hold a health reason)."""

import uuid
from collections.abc import Callable
from typing import Final

from sqlalchemy import func, or_, select

from ..engine.fields import Issue
from ..errors import Forbidden, NotFound
from ..hooks import User, UserLookup
from ..ids import uuid7
from ..schemas import (
    ApprovalSubstituteIn,
    ApprovalSubstituteOut,
    ApprovalSubstitutePage,
    ApprovalSubstituteShared,
)
from ..storage.models import ApprovalSubstitute, Workspace
from ..storage.tenant import OSSession
from . import events
from .context import Context, get_or_404, lookup, paginate, raise_issues
from .convert import workspace_out
from .stages import current_substitutions
from .users import lookup_user

__all__ = [
    "MAX_DAYS",
    "MAX_OPEN",
    "ApprovalSubstitutes",
    "current_substitutions",
    "remove_user_substitutes",
    "substitute_out",
]

MAX_DAYS: Final = 365  # a row covers at most a year
MAX_OPEN: Final = 50  # rows a user has that haven't ended


def substitute_out(row: ApprovalSubstitute) -> ApprovalSubstituteOut:
    return ApprovalSubstituteOut(
        id=row.id,
        user_id=row.user_id,
        substitute_id=row.substitute_id,
        workspace_id=row.workspace_id,
        start=row.start_date,
        end=row.end_date,
        note=row.note,
        created_by=row.created_by,
        created_at=row.created_at,
    )


def _shared(out: ApprovalSubstituteOut) -> ApprovalSubstituteShared:
    """The row as events carry it: without its note."""
    return ApprovalSubstituteShared(**out.model_dump(exclude={"note"}))


def remove_user_substitutes(s: OSSession, user_id: str) -> int:
    """Delete the rows naming `user_id` on either side, each with its `approval_substitute.deleted` event (`purge_user`,
    M8 part B plan, decision 15); how many went."""
    rows = list(
        s.scalars(
            select(ApprovalSubstitute)
            .where(or_(ApprovalSubstitute.user_id == user_id, ApprovalSubstitute.substitute_id == user_id))
            .order_by(ApprovalSubstitute.id)
        )
    )
    for row in rows:
        events.deleted(s, "approval_substitute", _shared(substitute_out(row)), workspace_id=row.workspace_id)
        s.delete(row)
    return len(rows)


class ApprovalSubstitutes:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def create(self, data: ApprovalSubstituteIn) -> ApprovalSubstituteOut:
        """A row for `user_id` (default: the caller). Refused (422 at its place): naming oneself (`substitute.self`),
        longer than a year (`substitute.too_long`), ending before it starts, more than 50 rows of the user that haven't
        ended, and a substitute not allowed `workspace.view` in the row's workspace (`substitute.no_view`, asked as
        them through `get_user`, when the hooks have it)."""
        ctx = self._ctx
        user_id = data.user_id or ctx.user.id
        issues: list[Issue] = []
        if data.substitute_id == user_id:
            issues.append(Issue("substitute.self", ("substitute_id",), {}))
        if data.end < data.start:
            issues.append(Issue("value.invalid", ("end",), {"reason": "end_before_start"}))
        elif (data.end - data.start).days >= MAX_DAYS + 1:
            issues.append(Issue("substitute.too_long", ("end",), {"max_days": MAX_DAYS}))
        raise_issues(issues)
        substitute: User | None = None
        lookups = isinstance(ctx.hooks, UserLookup)
        if lookups and data.workspace_id is not None:  # before the write: the host is never asked inside one
            substitute = lookup_user(ctx.hooks, ctx.tenant_id, data.substitute_id)
        with ctx.write() as s:
            workspace = None
            if data.workspace_id is not None:
                workspace = lookup(s, Workspace, data.workspace_id, ("workspace_id",), issues)
                if workspace is not None and not ctx.allowed("workspace.view", workspace_out(workspace)):
                    issues.append(Issue("reference.not_found", ("workspace_id",), {"id": str(data.workspace_id)}))
            raise_issues(issues)
            row = ApprovalSubstitute(
                id=uuid7(),
                user_id=user_id,
                substitute_id=data.substitute_id,
                workspace_id=data.workspace_id,
                start_date=data.start,
                end_date=data.end,
                note=data.note,
                created_by=ctx.user.id,
            )
            row.created_at = row.updated_at = ctx.now()
            out = substitute_out(row)
            ctx.authorize("substitute.manage", out)
            if workspace is not None and lookups:
                seen = substitute is not None and ctx.allowed_as(
                    s, substitute, "workspace.view", workspace_out(workspace)
                )
                if not seen:
                    issues.append(Issue("substitute.no_view", ("substitute_id",), {}))
            today = ctx.now().date()
            open_rows = s.scalar(
                select(func.count())
                .select_from(ApprovalSubstitute)
                .where(ApprovalSubstitute.user_id == user_id, ApprovalSubstitute.end_date >= today)
            )
            if (open_rows or 0) >= MAX_OPEN:
                issues.append(Issue("value.invalid", ("user_id",), {"reason": "too_many", "max": MAX_OPEN}))
            raise_issues(issues)
            s.add(row)
            s.flush()
            out = substitute_out(row)
            events.created(s, "approval_substitute", _shared(out), workspace_id=row.workspace_id)
            return out

    def delete(self, id: uuid.UUID) -> None:
        """The row's user, its substitute (declining the duty), or someone allowed `substitute.manage` on it; others
        get 404 when they can't view its workspace, else 403."""
        ctx = self._ctx
        with ctx.write() as s:
            row = get_or_404(s, ApprovalSubstitute, id)
            out = substitute_out(row)
            if row.substitute_id != ctx.user.id and row.user_id != ctx.user.id:
                if row.workspace_id is not None:
                    workspace = s.get(Workspace, row.workspace_id)
                    if workspace is None or not ctx.allowed("workspace.view", workspace_out(workspace)):
                        raise NotFound(f"ApprovalSubstitute {id} not found")
                ctx.authorize("substitute.manage", out)
            events.deleted(s, "approval_substitute", _shared(out), workspace_id=row.workspace_id)
            s.delete(row)

    # `list` comes last: as a class attribute it would shadow the builtin in the signatures above.
    def list(
        self,
        *,
        user: str | None = None,
        workspace_id: uuid.UUID | None = None,
        limit: int = 100,
        cursor: str | None = None,
    ) -> ApprovalSubstitutePage:
        """The rows naming the caller on either side; with `user`, that user's rows, which needs the right to manage
        some of them (403 otherwise) and lists those the caller may manage. `workspace_id` keeps the rows of that
        workspace. `users` names both sides of every row listed, through `get_user` when the hooks have it."""
        ctx = self._ctx
        me = ctx.user.id
        with ctx.read() as s:
            base = select(ApprovalSubstitute)
            keep: Callable[[ApprovalSubstituteOut], bool] | None = None
            if user is None or user == me:
                base = base.where(
                    or_(ApprovalSubstitute.user_id == me, ApprovalSubstitute.substitute_id == me)
                    if user is None
                    else ApprovalSubstitute.user_id == me
                )
            else:
                base = base.where(ApprovalSubstitute.user_id == user)
                if not self._manages_any(s, user, workspace_id):
                    raise Forbidden("substitute.manage is not allowed")

                def manages(out: ApprovalSubstituteOut) -> bool:
                    return ctx.allowed("substitute.manage", out)

                keep = manages

            if workspace_id is not None:
                base = base.where(ApprovalSubstitute.workspace_id == workspace_id)
            page = paginate(s, base, ApprovalSubstitute, limit=limit, cursor=cursor, convert=substitute_out, keep=keep)
        names: dict[str, str] = {}
        if isinstance(ctx.hooks, UserLookup) or ctx.hooks is None:  # after the read: never inside an operation
            for id in sorted({x for row in page.items for x in (row.user_id, row.substitute_id)}):
                found = lookup_user(ctx.hooks, ctx.tenant_id, id)
                if found is not None:
                    names[id] = found.display_name or id
        return ApprovalSubstitutePage(items=page.items, next_cursor=page.next_cursor, users=names)

    def _manages_any(self, s: OSSession, user: str, workspace_id: uuid.UUID | None) -> bool:
        """Whether the caller may manage some row of `user`: a tenant-wide one, or one of a workspace they view."""
        ctx = self._ctx

        def probe(ws: uuid.UUID | None) -> ApprovalSubstituteOut:
            day = ctx.now().date()
            return ApprovalSubstituteOut(
                id=uuid.UUID(int=0), user_id=user, substitute_id=user, workspace_id=ws, start=day, end=day,
                note=None, created_by=None, created_at=ctx.now(),
            )  # fmt: skip

        scopes: list[uuid.UUID | None] = (
            [workspace_id]
            if workspace_id is not None
            else [None, *s.scalars(select(Workspace.id).order_by(Workspace.id))]
        )
        return any(ctx.allowed("substitute.manage", probe(ws)) for ws in scopes)
