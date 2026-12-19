"""Who approves an approval stage (M8 spec §3.2): the facts `booking.approve` and
`workspace.approve` are asked with. The types' stages and the resources' fields are read once per operation, cached in
the session's `info` (dropped with what `Context` keeps when a part of the operation changes records)."""

import uuid
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from typing import TYPE_CHECKING, Any

from sqlalchemy import or_, select

from ..engine.approval import (
    ApprovalStage,
    approver_fields,
    field_principals,
    named,
    referenced_ids,
    stage_at,
    stages_of,
)
from ..engine.localtime import zone
from ..hooks import BookingFacts, User, reserved_user_id
from ..schemas import BookingDraft, BookingOut, SeriesOut
from ..storage.models import ApprovalSubstitute, BookingType, Resource, ResourceType, Workspace, WorkspaceNode
from ..storage.tenant import OSSession

if TYPE_CHECKING:
    from .context import Context

__all__ = [
    "STAGE_FIELDS_KEY",
    "STAGE_TYPES_KEY",
    "SUBSTITUTIONS_KEY",
    "WORKSPACE_APPROVERS_KEY",
    "acting_for",
    "current_substitutions",
    "on_behalf_of",
    "prime_stages",
    "stage_facts",
    "stage_principals",
    "standing_in_for",
    "stands_in",
    "substitutes_of",
    "workspace_approvers",
]

STAGE_TYPES_KEY = "open_scheduler.stage_types"  # type id → its stages as they count now
STAGE_FIELDS_KEY = "open_scheduler.stage_fields"  # resource id → its custom fields
WORKSPACE_APPROVERS_KEY = "open_scheduler.workspace_approvers"  # the workspaces where the user approves some stage
SUBSTITUTIONS_KEY = "open_scheduler.substitutions"  # workspace id → whom the user stands in for there today

Target = BookingOut | BookingDraft | SeriesOut


def stage_facts(
    ctx: "Context", s: OSSession, target: Target, base: BookingFacts, *, user: User | None = None
) -> BookingFacts:
    """`base` with the stage facts for the user (or `user`, whom a substitute stands in for) on `booking.approve`
    (decisions 1, 10, 19). A target with an `approval_stage` is a request at that stage (a draft at the stage it's
    asked about, a series at its computed stage); any other is a booking that isn't requested."""
    who = user or ctx.user
    stages = _type_stages(s, [target.booking_type_id]).get(target.booking_type_id, ())
    ids = [a.resource_id for a in target.resources]
    if target.approval_stage is None or not stages:
        names = [stage for stage in stages if stage.field is not None]
        approver = not base.involved and any(_names_user(ctx, s, stage, ids, target, who) for stage in names)
        return replace(base, stage_approver=approver, stage_permission="booking.approve")
    stage = stage_at(stages, target.approval_stage)[1]
    if stage.field is None:
        return replace(base, stage_approver=False, stage_permission=stage.permission)
    users, groups = _current_principals(ctx, s, stage.field, ids, target)
    if not users and not groups:  # nobody left to approve it: the holders of booking.approve (§3.2)
        return replace(base, stage_approver=False, stage_permission="booking.approve")
    approver = not base.involved and named(users, groups, who.id, who.groups)
    return replace(base, stage_approver=approver, stage_permission=None)


def workspace_approvers(ctx: "Context", s: OSSession) -> frozenset[uuid.UUID]:
    """The workspaces where the user approves some stage of a type that needs approval (decision 4): one of their
    permissions there is a permission stage's, or they're named (or one of their groups is) in a field stage's field
    on a resource of the workspace's tree, other than their own row. An over-approximation: a hint for UIs and the
    inbox's scope; each booking is still asked. Computed once per operation for every workspace."""
    found: frozenset[uuid.UUID] | None = s.info.get(WORKSPACE_APPROVERS_KEY)
    if found is not None:
        return found
    permissions: dict[uuid.UUID, set[str]] = {}
    fields: dict[uuid.UUID, set[str]] = {}
    rows = s.execute(
        select(BookingType.workspace_id, BookingType.approval_stages).where(BookingType.approval == "required")
    )
    for workspace_id, raw in rows:
        for stage in stages_of(raw, "required"):
            if stage.field is not None:
                fields.setdefault(workspace_id, set()).add(stage.field)
            elif stage.permission is not None:
                permissions.setdefault(workspace_id, set()).add(stage.permission)
    approves = {ws for ws, wanted in permissions.items() if wanted & ctx.permissions_in(s, ws)}
    if fields.keys() - approves:
        trees = [
            (workspace_id, approver_fields(values, defs), user_id)
            for workspace_id, values, defs, user_id in s.execute(
                select(WorkspaceNode.workspace_id, Resource.fields, ResourceType.field_defs, Resource.user_id)
                .join(Resource, Resource.id == WorkspaceNode.resource_id)
                .join(ResourceType, ResourceType.id == Resource.resource_type_id)
                .where(WorkspaceNode.workspace_id.in_(list(fields.keys() - approves)))
            )
        ]
        refs = referenced_ids(
            (values or {}).get(key) for workspace_id, values, _ in trees for key in fields[workspace_id]
        )
        referenced = ctx.resource_users(s, sorted(refs))  # M10 spec §3.5: one query for every reference
        for workspace_id, values, row_user in trees:
            if workspace_id in approves or row_user == ctx.user.id:
                continue
            for key in fields[workspace_id]:
                users, groups = _principals_of([(values or {}).get(key)], referenced)
                if named(users, groups, ctx.user.id, ctx.user.groups):
                    approves.add(workspace_id)
                    break
    approves |= _substituted_workspaces(ctx, s, permissions.keys() | fields.keys())
    found = frozenset(approves)
    s.info[WORKSPACE_APPROVERS_KEY] = found
    return found


def prime_stages(
    ctx: "Context", s: OSSession, resource_ids: Sequence[uuid.UUID], type_ids: Sequence[uuid.UUID]
) -> None:
    """Read the stages of these types, and, when one has a field stage, the fields of these resources and the users of
    the resources those fields reference, in one query each, before asking about many bookings (a timeline, a list)."""
    stages = _type_stages(s, type_ids)
    keys = {stage.field for id in type_ids for stage in stages.get(id, ()) if stage.field is not None}
    if keys:
        fields = _resource_fields(s, resource_ids)
        refs = referenced_ids(fields.get(id, {}).get(key) for id in resource_ids for key in keys)
        if refs:
            ctx.resource_users(s, sorted(refs))


def stage_principals(
    ctx: "Context", s: OSSession, key: str, resource_ids: Sequence[uuid.UUID]
) -> tuple[frozenset[str], frozenset[str]]:
    """The users and groups a field stage's field `key` names on these resources (M8 spec §3.2): a `principals`
    value's, and the user of the resource a `resource` value references (M10 spec §3.5). A reference to a resource
    without a user, or to none any more, names nobody."""
    fields = _resource_fields(s, resource_ids)
    values = [fields.get(id, {}).get(key) for id in resource_ids]
    return _principals_of(values, ctx.resource_users(s, sorted(referenced_ids(values))))


def _principals_of(
    values: Sequence[object], referenced: Mapping[uuid.UUID, str | None]
) -> tuple[frozenset[str], frozenset[str]]:
    users, groups = field_principals(values)
    named_users = {referenced.get(id) for id in referenced_ids(values)}
    return users | {u for u in named_users if u is not None and not reserved_user_id(u)}, groups


# --- reading ----------------------------------------------------------------------------------------------------------


def _type_stages(s: OSSession, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, tuple[ApprovalStage, ...]]:
    """The stages of at least these types as they count now (none for a type that doesn't need approval)."""
    known: dict[uuid.UUID, tuple[ApprovalStage, ...]] = s.info.setdefault(STAGE_TYPES_KEY, {})
    missing = [id for id in dict.fromkeys(ids) if id not in known]
    if missing:
        rows = s.execute(
            select(BookingType.id, BookingType.approval, BookingType.approval_stages).where(BookingType.id.in_(missing))
        )
        for id, approval, raw in rows:
            known[id] = stages_of(raw, approval) if approval == "required" else ()
        for id in missing:
            known.setdefault(id, ())
    return known


def _resource_fields(s: OSSession, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, Mapping[str, Any]]:
    """The custom fields of at least these resources, as a field stage reads them (`approver_fields`)."""
    known: dict[uuid.UUID, Mapping[str, Any]] = s.info.setdefault(STAGE_FIELDS_KEY, {})
    missing = [id for id in dict.fromkeys(ids) if id not in known]
    if missing:
        rows = s.execute(
            select(Resource.id, Resource.fields, ResourceType.field_defs)
            .join(ResourceType, ResourceType.id == Resource.resource_type_id)
            .where(Resource.id.in_(missing))
        )
        known.update({id: approver_fields(fields, defs) for id, fields, defs in rows})
        for id in missing:
            known.setdefault(id, {})
    return known


def _current_principals(
    ctx: "Context", s: OSSession, key: str, resource_ids: Sequence[uuid.UUID], target: Target
) -> tuple[frozenset[str], frozenset[str]]:
    """The users and groups the field names on the target's resources, less the users involved in it (decision 10);
    groups always count."""
    users, groups = stage_principals(ctx, s, key, resource_ids)
    rows = ctx.resource_users(s, resource_ids)
    involved = {target.created_by, target.booked_for, *(rows[id] for id in resource_ids)}
    return users - {user for user in involved if user is not None}, groups


def _names_user(
    ctx: "Context", s: OSSession, stage: ApprovalStage, ids: Sequence[uuid.UUID], target: Target, who: User
) -> bool:
    assert stage.field is not None
    users, groups = _current_principals(ctx, s, stage.field, ids, target)
    return named(users, groups, who.id, who.groups)


def _substituted_workspaces(ctx: "Context", s: OSSession, staged: Iterable[uuid.UUID]) -> set[uuid.UUID]:
    """The workspaces where the user has a substitute row around now (decision 4): its own, or, for a tenant-wide
    one, each of `staged`, those whose types need approval."""
    today = ctx.now().date()
    rows = s.scalars(
        select(ApprovalSubstitute.workspace_id)
        .where(
            ApprovalSubstitute.substitute_id == ctx.user.id,
            ApprovalSubstitute.start_date <= today + timedelta(days=1),
            ApprovalSubstitute.end_date >= today - timedelta(days=1),
        )
        .distinct()
    )
    found: set[uuid.UUID] = set()
    for workspace_id in rows:
        found |= set(staged) if workspace_id is None else {workspace_id}
    return found


# --- substitutes (M8 spec §3.3) ---------------------------------------------------------------------------------------


def current_substitutions(
    s: OSSession, substitute_id: str, workspace_id: uuid.UUID, today: date
) -> list[ApprovalSubstitute]:
    """The rows that make `substitute_id` stand in for someone in the workspace on `today` (its zone's day): the
    workspace's and the tenant-wide ones, by the user they stand in for, then by id."""
    return list(
        s.scalars(
            select(ApprovalSubstitute)
            .where(
                ApprovalSubstitute.substitute_id == substitute_id,
                or_(ApprovalSubstitute.workspace_id == workspace_id, ApprovalSubstitute.workspace_id.is_(None)),
                ApprovalSubstitute.start_date <= today,
                ApprovalSubstitute.end_date >= today,
            )
            .order_by(ApprovalSubstitute.user_id, ApprovalSubstitute.id)
        )
    )


def substitutes_of(s: OSSession, user_ids: Iterable[str], workspace_id: uuid.UUID, now: datetime) -> set[str]:
    """Who stands in for any of `user_ids` in the workspace today, in its zone (the substitutes a request's notice
    also goes to, decision 14): the workspace's rows and the tenant-wide ones."""
    users = sorted(set(user_ids))
    if not users:
        return set()
    name = s.scalar(select(Workspace.time_zone).where(Workspace.id == workspace_id))
    today = now.astimezone(zone(name or "UTC")).date()
    rows = s.scalars(
        select(ApprovalSubstitute.substitute_id).where(
            ApprovalSubstitute.user_id.in_(users),
            or_(ApprovalSubstitute.workspace_id == workspace_id, ApprovalSubstitute.workspace_id.is_(None)),
            ApprovalSubstitute.start_date <= today,
            ApprovalSubstitute.end_date >= today,
        )
    )
    return set(rows)


def standing_in_for(s: OSSession, substitute_id: str, now: datetime) -> list[str]:
    """Whom `substitute_id` may stand in for around `now` in some zone (a day either side of UTC's): the users
    `Context.prepare_stages` looks up before an operation (decision 20)."""
    today = now.astimezone(UTC).date()
    rows = s.scalars(
        select(ApprovalSubstitute.user_id)
        .where(
            ApprovalSubstitute.substitute_id == substitute_id,
            ApprovalSubstitute.start_date <= today + timedelta(days=1),
            ApprovalSubstitute.end_date >= today - timedelta(days=1),
        )
        .distinct()
        .order_by(ApprovalSubstitute.user_id)
    )
    return list(rows)


def acting_for(ctx: "Context", s: OSSession, target: Target) -> str | None:
    """The user the caller approves a requested booking or series for, as their current substitute, or None
    (decision 11): the first by id, among the users they stand in for today in the workspace's zone, for whom the
    caller may act. Never on a booking the caller is involved in, and only while the caller views the workspace."""
    if target.approval_stage is None or ctx.hooks is None:
        return None
    standing = _standing(ctx, s, target.workspace_id)
    if not standing or ctx.facts(s, target).involved:
        return None
    from .convert import workspace_out  # convert imports context, which imports this module

    workspace = s.get(Workspace, target.workspace_id)
    if workspace is None or not ctx.allowed("workspace.view", workspace_out(workspace)):
        return None
    return next((user_id for user_id in standing if _stands_in(ctx, s, target, user_id)), None)


def on_behalf_of(ctx: "Context", s: OSSession, target: Target) -> str | None:
    """Whom the caller approves or declines the booking for (the history's `on_behalf_of`): None when they may in
    their own right, else the user they stand in for (`acting_for`)."""
    if ctx.hooks is None or ctx.allowed("booking.approve", target, substitute=False):
        return None
    return acting_for(ctx, s, target)


def stands_in(ctx: "Context", s: OSSession, workspace_id: uuid.UUID) -> bool:
    """Whether the caller stands in for anyone today in the workspace's zone: a cheap first question before asking
    `booking.approve` again for a substitute (read once per operation and workspace)."""
    return bool(_standing(ctx, s, workspace_id))


def _standing(ctx: "Context", s: OSSession, workspace_id: uuid.UUID) -> tuple[str, ...]:
    """The users the caller stands in for today in the workspace's zone, by id; read once per operation and
    workspace."""
    known: dict[uuid.UUID, tuple[str, ...]] = s.info.setdefault(SUBSTITUTIONS_KEY, {})
    found = known.get(workspace_id)
    if found is None:
        name = s.scalar(select(Workspace.time_zone).where(Workspace.id == workspace_id))
        today = ctx.now().astimezone(zone(name or "UTC")).date()
        rows = current_substitutions(s, ctx.user.id, workspace_id, today)
        found = tuple(dict.fromkeys(row.user_id for row in rows if row.user_id != ctx.user.id))
        known[workspace_id] = found
    return found


def _stands_in(ctx: "Context", s: OSSession, target: Target, user_id: str) -> bool:
    """Whether the caller may act for `user_id` (V) on the target (decision 11): V isn't involved, may view it, and is
    named in its stage's field, or, as the host answers for V (with `get_user`'s user, prepared before the operation),
    is allowed `booking.approve` without escalation. Asked as V without substitution, so it isn't transitive."""
    prepared, user = ctx.prepared_user(user_id)
    if prepared and user is None:
        return False  # the host doesn't know them
    as_v = user if user is not None else User(id=user_id)
    facts = ctx.facts(s, target, user_id=user_id)
    if facts.involved or not ctx.allowed_as(s, as_v, "booking.view", target, booking=facts):
        return False
    staged = stage_facts(ctx, s, target, facts, user=as_v)
    if staged.stage_approver:
        return True
    if user is None:  # through a permission only with the host's own user (spec §3.3)
        return False
    return ctx.allowed_as(s, user, "booking.approve", target, booking=replace(staged, escalation=False))
