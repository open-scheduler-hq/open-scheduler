"""Purging a user (M7 spec §3.6): what the library and its plugins keep of one user of a tenant goes, in one write,
all or nothing: their role assignments, their rows among notices' recipients (and their notices that no one else
received), their entries in resources' `principals` fields (M8 spec §2.1), the approval substitute rows naming them
on either side (§3.3), and what each plugin's `purge_user` removes or queues in the same write (a plugin may unlink
a resource from the user later, in its job). Bookings, the event log, quotas and resources stay: they are the tenant's
records, and the library leaves a resource's `user_id` as it is, so the person's row stays in the timeline."""

from collections.abc import Callable
from typing import Any, cast

from sqlalchemy import CursorResult, delete, exists, or_, select

from ..engine.fields import PURGED_PRINCIPAL, FieldType, Issue
from ..errors import ValidationFailed
from ..hooks import reserved_user_id
from ..plugins import PurgeContext
from ..schemas import PurgeReport
from ..storage.models import Notice, NoticeRecipient, Resource, ResourceType
from ..storage.tenant import OSSession
from . import events
from .context import Context, field_defs
from .convert import resource_out
from .quotas import remove_group
from .resources import resource_event_facts
from .roles import remove_user_assignments, users_admin_assignments
from .substitutes import remove_user_substitutes

__all__ = ["check_user_id", "purge_group", "purge_user", "refuse_user_id"]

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


def _remove_from_principal_fields(s: OSSession, entry: dict[str, str]) -> int:
    """Take the principal `entry` (a user or a group) out of every resource's `principals` values (M8 spec §2.1): the
    resources whose types have such fields and that hold a value under one are read (the database finds them), the
    lists are edited here, and each changed resource is saved with a `resource.updated` event. A value of a wrong shape
    is left as it is; one the removal would empty keeps `PURGED_PRINCIPAL`, which matches no one. How many resources
    changed."""
    changed = 0
    for kind in s.scalars(select(ResourceType).order_by(ResourceType.id)):
        defs = field_defs(kind.field_defs)
        keys = [d.key for d in defs if d.type == FieldType.PRINCIPALS]
        if not keys:
            continue
        held = or_(*(Resource.fields[key].as_string().is_not(None) for key in keys))
        for resource in s.scalars(select(Resource).where(Resource.resource_type_id == kind.id, held)):
            values = dict(resource.fields)
            for key in keys:
                value = values.get(key)
                if isinstance(value, list) and entry in value:
                    kept = [item for item in cast(list[object], value) if item != entry]
                    values[key] = kept or [dict(PURGED_PRINCIPAL)]  # never emptied: an empty field may let anyone in
            if values == resource.fields:
                continue
            before = resource_out(resource, defs)
            resource.fields = values
            s.flush()
            facts = resource_event_facts(defs, people=kind.people)
            events.updated(s, "resource", before, resource_out(resource, defs), workspace_id=None, facts=facts)
            changed += 1
    return changed


def purge_user(ctx: Context, user_id: str, *, only_if: Callable[[OSSession], bool] | None = None) -> PurgeReport:
    """Purge `user_id` from `ctx`'s tenant as `ctx`'s user: `tenant.admin`, then `role.assign` on each of their
    assignments (the library's own context, without hooks, allows everything). `LastAdmin` when they hold the last
    admin assignment, or the last that makes anyone an admin. A purge that deadlocks with another write of the tenant,
    such as the tenant's own deletion, runs again (`Context.write_again`), `only_if` too: it's asked first in the
    write, and nothing goes when it says no."""
    vacant = users_admin_assignments(ctx, user_id)

    def purged(s: OSSession) -> PurgeReport:
        ctx.authorize("tenant.admin", None)
        if only_if is not None and not only_if(s):
            nothing = {"role_assignments": 0, "notices": 0, "resources": 0, "approval_substitutes": 0}
            return PurgeReport(user_id=user_id, **nothing, plugins={}, skipped=ctx.plugins.purge_skipped)
        assignments = remove_user_assignments(ctx, s, user_id, vacant)
        notices = _remove_from_notices(ctx.tenant_id, s, user_id)
        resources = _remove_from_principal_fields(s, {"kind": "user", "id": user_id})
        substitutes = remove_user_substitutes(s, user_id)
        plugins = ctx.plugins.purge_user(PurgeContext(ctx.tenant_id, s, ctx.now()), user_id)
        s.flush()
        return PurgeReport(
            user_id=user_id,
            role_assignments=assignments,
            notices=notices,
            resources=resources,
            approval_substitutes=substitutes,
            plugins=plugins,
            skipped=ctx.plugins.purge_skipped,
        )

    return ctx.write_again(purged)


def purge_group(ctx: Context, group_id: str) -> int:
    """Take the group `group_id`, which the host deleted, out of every resource's `principals` fields of `ctx`'s
    tenant, as `purge_user` does a user: a field stage then falls back to the holders of
    `booking.approve` (M8 spec §3.2) instead of waiting for a group nobody is in. And out of every quota that counts
    per group, with what the quota holds of it (M8 spec §14.9). It runs again after a deadlock,
    as `purge_user` does. How many resources changed."""

    def purged(s: OSSession) -> int:
        remove_group(ctx, s, group_id)  # quotas before resources, as every write locks them (M2 spec §8.3)
        changed = _remove_from_principal_fields(s, {"kind": "group", "id": group_id})
        s.flush()
        return changed

    return ctx.write_again(purged)
