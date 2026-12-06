"""Purging a user (M7 spec §3.6): what the library and its plugins keep of one user of a tenant goes, in one write,
all or nothing: their role assignments, their rows among notices' recipients (and their notices that no one else
received), and what each plugin's `purge_user` removes. Bookings, the event log, quotas and resources stay: they are
the tenant's records, and a resource's `user_id` keeps the person's row in the timeline."""

from typing import Any, cast

from sqlalchemy import CursorResult, delete, exists, select

from ..engine.fields import Issue
from ..errors import ValidationFailed
from ..hooks import reserved_user_id
from ..plugins import PurgeContext
from ..schemas import PurgeReport
from ..storage.models import Notice, NoticeRecipient
from ..storage.tenant import OSSession
from .context import Context
from .roles import remove_user_assignments

__all__ = ["check_user_id", "purge_user", "refuse_user_id"]

_CHUNK = 500  # notice ids per statement: far below SQLite's 32,766 variables and PostgreSQL's 65,535 parameters


def check_user_id(user_id: str) -> str | None:
    """Why `user_id` can't be a user to purge, or None: 1 to 255 characters, no NUL, not one of the library's own."""
    if not 1 <= len(user_id) <= 255:
        return "length"
    if "\x00" in user_id:
        return "nul_character"
    if reserved_user_id(user_id):
        return "reserved"
    return None


def refuse_user_id(user_id: str) -> None:
    """422 `value.invalid` on `id` for an id `check_user_id` refuses (the API's `DELETE /v1/users`)."""
    reason = check_user_id(user_id)
    if reason is not None:
        raise ValidationFailed([Issue("value.invalid", ("id",), {"reason": reason})])


def _remove_from_notices(tenant_id: str, s: OSSession, user_id: str) -> int:
    """Delete the user's rows among notices' recipients, then those of their notices left with no recipient (others
    stored without one aren't theirs), a chunk of notices at a time; how many rows of theirs went."""
    tenant = NoticeRecipient.tenant_id == tenant_id
    theirs = list(s.scalars(select(NoticeRecipient.notice_id).where(tenant, NoticeRecipient.user_id == user_id)))
    removed = 0
    others = exists().where(NoticeRecipient.tenant_id == tenant_id, NoticeRecipient.notice_id == Notice.id)
    for start in range(0, len(theirs), _CHUNK):
        chunk = theirs[start : start + _CHUNK]
        rows = delete(NoticeRecipient).where(
            tenant, NoticeRecipient.user_id == user_id, NoticeRecipient.notice_id.in_(chunk)
        )
        removed += cast(CursorResult[Any], s.execute(rows.execution_options(synchronize_session=False))).rowcount
        orphaned = delete(Notice).where(Notice.tenant_id == tenant_id, Notice.id.in_(chunk), ~others)
        s.execute(orphaned.execution_options(synchronize_session=False))
    return removed


def purge_user(ctx: Context, user_id: str) -> PurgeReport:
    """Purge `user_id` from `ctx`'s tenant as `ctx`'s user: `tenant.admin`, then `role.assign` on each of their
    assignments (the library's own context, without hooks, allows everything). `LastAdmin` when they hold the last
    admin assignment."""
    with ctx.write() as s:
        ctx.authorize("tenant.admin", None)
        assignments = remove_user_assignments(ctx, s, user_id)
        notices = _remove_from_notices(ctx.tenant_id, s, user_id)
        plugins = ctx.plugins.purge_user(PurgeContext(ctx.tenant_id, s, ctx.now()), user_id)
        s.flush()
    return PurgeReport(user_id=user_id, role_assignments=assignments, notices=notices, plugins=plugins)
