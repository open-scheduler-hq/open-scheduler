"""Storage rows → output models. Custom field values are filtered to the keys still defined (spec §2.3)."""

import uuid
from collections.abc import Mapping, Sequence
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from ..engine.counted_days import Spans
from ..engine.fields import FieldDef, visible_values
from ..schemas import (
    AllocationOut,
    BlockedPeriodOut,
    BookingOut,
    BookingTypeOut,
    CalendarExceptionIn,
    CalendarOut,
    CarryOverIn,
    CountedDaysOut,
    HolidayRegionIn,
    NodeOut,
    PrincipalOut,
    ProRateIn,
    QuotaAllowanceOut,
    QuotaGrantOut,
    QuotaOut,
    ResourceOut,
    ResourceTypeOut,
    RoleAssignmentOut,
    RoleOut,
    SeriesOut,
    StatusChangeOut,
    UnitTextOut,
    WebhookAttemptOut,
    WebhookOut,
    WeekPatternIn,
    WorkspaceOut,
    WorkspaceViews,
)
from ..storage.models import (
    BlockedPeriod,
    Booking,
    BookingSeries,
    BookingStatusChange,
    BookingType,
    Calendar,
    Quota,
    QuotaAllowance,
    QuotaGrant,
    Resource,
    ResourceType,
    Role,
    RoleAssignment,
    Webhook,
    WebhookAttempt,
    Workspace,
    WorkspaceNode,
)
from .context import field_defs
from .webhook_errors import code_of

__all__ = [
    "blocked_period_out",
    "booking_out",
    "booking_type_out",
    "calendar_out",
    "carry_over_in",
    "carry_over_stored",
    "counted_days_in",
    "counted_days_out",
    "counted_days_stored",
    "node_out",
    "quota_allowance_out",
    "quota_grant_out",
    "quota_out",
    "resource_out",
    "resource_type_out",
    "role_assignment_out",
    "role_out",
    "series_out",
    "status_change_out",
    "webhook_attempt_out",
    "webhook_out",
    "workspace_out",
]


def _stored_views(views: Mapping[str, Any] | None) -> WorkspaceViews:
    """A workspace's stored views, without the keys this engine doesn't know: a newer one may have stored them, and
    during a rolling upgrade or a rollback this one still reads the workspace (writes refuse unknown keys)."""
    known = WorkspaceViews.model_fields
    return WorkspaceViews.model_validate({key: value for key, value in (views or {}).items() if key in known})


def workspace_out(w: Workspace) -> WorkspaceOut:
    return WorkspaceOut(
        id=w.id,
        name=w.name,
        time_zone=w.time_zone,
        description=w.description,
        views=_stored_views(w.views),
        metadata=w.meta,
        external_id=w.external_id,
        created_at=w.created_at,
        updated_at=w.updated_at,
        product=w.product,
    )


def unit_texts_out(t: ResourceType) -> dict[str, UnitTextOut]:
    """The type's capacity unit by language."""
    return {tag: UnitTextOut(other=text["other"], one=text.get("one")) for tag, text in t.capacity_unit_texts.items()}


def resource_type_out(t: ResourceType) -> ResourceTypeOut:
    return ResourceTypeOut(
        id=t.id,
        name=t.name,
        capacity_unit=t.capacity_unit,
        capacity_unit_texts=unit_texts_out(t),
        default_capacity=t.default_capacity,
        field_defs=field_defs(t.field_defs),
        calendar_id=t.calendar_id,
        people=t.people,
        description=t.description,
        metadata=t.meta,
        external_id=t.external_id,
        created_at=t.created_at,
        updated_at=t.updated_at,
    )


def resource_out(r: Resource, defs: Sequence[FieldDef] | None = None) -> ResourceOut:
    defs = field_defs(r.resource_type.field_defs) if defs is None else defs
    return ResourceOut(
        id=r.id,
        resource_type_id=r.resource_type_id,
        name=r.name,
        capacity=r.capacity,
        fields=visible_values(defs, r.fields),
        calendar_id=r.calendar_id,
        user_id=r.user_id,
        active_until=r.active_until,
        description=r.description,
        metadata=r.meta,
        external_id=r.external_id,
        created_at=r.created_at,
        updated_at=r.updated_at,
    )


def calendar_out(c: Calendar) -> CalendarOut:
    return CalendarOut(
        id=c.id,
        name=c.name,
        parent_id=c.parent_id,
        time_zone=c.time_zone,
        weeks=[WeekPatternIn.model_validate(item) for item in c.weeks],
        holidays=[HolidayRegionIn.model_validate(item) for item in c.holidays],
        exceptions=[CalendarExceptionIn.model_validate(item) for item in c.exceptions],
        description=c.description,
        metadata=c.meta,
        external_id=c.external_id,
        created_at=c.created_at,
        updated_at=c.updated_at,
    )


def node_out(n: WorkspaceNode) -> NodeOut:
    return NodeOut(
        id=n.id,
        workspace_id=n.workspace_id,
        parent_id=n.parent_id,
        resource_id=n.resource_id,
        label=n.label,
        position=n.position,
    )


def booking_type_out(t: BookingType) -> BookingTypeOut:
    return BookingTypeOut(
        id=t.id,
        workspace_id=t.workspace_id,
        name=t.name,
        color=t.color,
        field_defs=field_defs(t.field_defs),
        blocks=t.blocks,  # pyright: ignore[reportArgumentType]
        default_amount=t.default_amount,
        on_conflict=t.on_conflict,  # pyright: ignore[reportArgumentType]
        granularity=t.granularity,  # pyright: ignore[reportArgumentType]
        minute_step=t.minute_step,
        rules=t.rules,  # pyright: ignore[reportArgumentType]
        approval=t.approval,  # pyright: ignore[reportArgumentType]
        approval_stages=t.approval_stages,  # pyright: ignore[reportArgumentType]
        privacy=t.privacy,  # pyright: ignore[reportArgumentType]
        private_label=t.private_label,
        handover=t.handover,  # pyright: ignore[reportArgumentType]
        tentative=t.tentative,
        category=t.category,
        archived=t.archived,
        kind=t.kind,
        prototype=t.prototype,
        resource_type_ids=[uuid.UUID(id) for id in t.resource_type_ids or ()],
        description=t.description,
        metadata=t.meta,
        external_id=t.external_id,
        created_at=t.created_at,
        updated_at=t.updated_at,
    )


def blocked_period_out(p: BlockedPeriod) -> BlockedPeriodOut:
    return BlockedPeriodOut(
        id=p.id,
        workspace_id=p.workspace_id,
        name=p.name,
        start=p.start_at,
        end=p.end_at,
        booking_type_ids=p.booking_type_ids,  # pyright: ignore[reportArgumentType]
        node_ids=p.node_ids,  # pyright: ignore[reportArgumentType]
        on_violation=p.on_violation,  # pyright: ignore[reportArgumentType]
        description=p.description,
        metadata=p.meta,
        external_id=p.external_id,
        created_at=p.created_at,
        updated_at=p.updated_at,
    )


def booking_out(b: Booking, defs: Sequence[FieldDef] | None = None, *, now: datetime | None = None) -> BookingOut:
    """`now`: the read's clock, which `overdue` needs; without it `overdue` is false, as in
    event data."""
    defs = field_defs(b.booking_type.field_defs) if defs is None else defs
    return BookingOut(
        id=b.id,
        workspace_id=b.workspace_id,
        booking_type_id=b.booking_type_id,
        start=b.start_at,
        end=b.end_at,
        resources=[AllocationOut(resource_id=a.resource_id, amount=a.amount) for a in b.allocations],
        fields=visible_values(defs, b.fields),
        description=b.description,
        metadata=b.meta,
        external_id=b.external_id,
        created_by=b.created_by,
        booked_for=b.booked_for,
        status=b.status,  # pyright: ignore[reportArgumentType]
        version=b.version,
        created_at=b.created_at,
        updated_at=b.updated_at,
        series_id=b.series_id,
        recurrence_id=b.recurrence_id,
        approval_stage=b.approval_stage,
        handover=b.booking_type.handover,  # pyright: ignore[reportArgumentType]
        checked_out_at=b.checked_out_at,
        checked_out_by=b.checked_out_by,
        returned_at=b.returned_at,
        returned_by=b.returned_by,
        overdue=now is not None and is_overdue(b, now),
        tentative=b.tentative,
    )


def is_overdue(b: Booking, now: datetime) -> bool:
    """Checked out, not returned, and past its end (M8 spec §5.1)."""
    return b.checked_out_at is not None and b.returned_at is None and b.end_at <= now


def series_out(x: BookingSeries, defs: Sequence[FieldDef] | None = None, *, stage: str | None = None) -> SeriesOut:
    """`excluded` is stored as UTC ISO strings, in order. `stage`: the series' approval stage, which isn't stored
    (`booking_status.series_stages` finds it), for the reads and writes that show it."""
    defs = field_defs(x.booking_type.field_defs) if defs is None else defs
    return SeriesOut(
        id=x.id,
        workspace_id=x.workspace_id,
        booking_type_id=x.booking_type_id,
        rule=x.rule,
        time_zone=x.time_zone,
        start=x.start_at,
        end=x.end_at,
        resources=[AllocationOut(resource_id=a.resource_id, amount=a.amount) for a in x.allocations],
        fields=visible_values(defs, x.fields),
        description=x.description,
        metadata=x.meta,
        external_id=x.external_id,
        created_by=x.created_by,
        booked_for=x.booked_for,
        excluded=[datetime.fromisoformat(text) for text in x.excluded],
        version=x.version,
        created_at=x.created_at,
        updated_at=x.updated_at,
        approval_stage=stage,
        tentative=x.tentative,
    )


def status_change_out(c: BookingStatusChange, *, show_comment: bool) -> StatusChangeOut:
    return StatusChangeOut(
        id=c.id,
        booking_id=c.booking_id,
        status=c.status,  # pyright: ignore[reportArgumentType]
        comment=c.comment if show_comment else None,
        user_id=c.user_id,
        created_at=c.created_at,
        stage=c.stage,
        on_behalf_of=c.on_behalf_of,
        handover=c.handover,  # pyright: ignore[reportArgumentType]
    )


def carry_over_stored(given: CarryOverIn | None) -> dict[str, Any] | None:
    """A quota's `carry_over` as stored: its cap as a string, so no decimal is lost to a JSON float."""
    if given is None:
        return None
    return {"max": None if given.max is None else str(given.max), "expires_after": given.expires_after}


def carry_over_in(stored: Mapping[str, Any] | None) -> CarryOverIn | None:
    if stored is None:
        return None
    cap = stored.get("max")
    return CarryOverIn(max=None if cap is None else Decimal(str(cap)), expires_after=stored.get("expires_after"))


def counted_days_in(stored: Mapping[str, Sequence[Sequence[str | None]]]) -> dict[str, Spans]:
    """A quota's `counted_days` for the engine, by the type's id."""

    def day(text: str | None) -> date | None:
        return None if text is None else date.fromisoformat(text)

    return {id: tuple((day(first), day(last)) for first, last in spans) for id, spans in stored.items()}


def counted_days_stored(days: Mapping[str, Spans]) -> dict[str, list[list[str | None]]]:
    """The days as a quota stores them."""
    return {id: [[None if day is None else day.isoformat() for day in span] for span in days[id]] for id in days}


def counted_days_out(
    stored: Mapping[str, Sequence[Sequence[str | None]]], order: Sequence[str] = ()
) -> list[CountedDaysOut]:
    """A quota's `counted_days` as the API shows them; the types of `order` come in it."""
    days = counted_days_in(stored)
    ids = [id for id in order if id in days]
    return [
        CountedDaysOut(booking_type_id=uuid.UUID(id), counts_from=first, counts_until=last)
        for id in dict.fromkeys([*ids, *days])
        for first, last in days[id]
    ]


def quota_out(q: Quota) -> QuotaOut:
    return QuotaOut(
        id=q.id,
        workspace_id=q.workspace_id,
        name=q.name,
        booking_type_ids=q.booking_type_ids,  # pyright: ignore[reportArgumentType]
        counted_days=counted_days_out(q.counted_days, q.counted_type_ids),
        unit=q.unit,  # pyright: ignore[reportArgumentType]
        per=q.per,  # pyright: ignore[reportArgumentType]
        group_ids=q.group_ids,
        period=q.period,  # pyright: ignore[reportArgumentType]
        year_start_month=q.year_start_month,
        allowance=q.allowance,
        on_exceed=q.on_exceed,  # pyright: ignore[reportArgumentType]
        carry_over=carry_over_in(q.carry_over),
        pro_rate=None if q.pro_rate is None else ProRateIn.model_validate(q.pro_rate),
        weight=q.weight,  # pyright: ignore[reportArgumentType]
        balances=q.balances,  # pyright: ignore[reportArgumentType]
        prototype=q.prototype,
        description=q.description,
        metadata=q.meta,
        external_id=q.external_id,
        created_at=q.created_at,
        updated_at=q.updated_at,
    )


def quota_grant_out(g: QuotaGrant) -> QuotaGrantOut:
    return QuotaGrantOut(
        id=g.id,
        quota_id=g.quota_id,
        subject=g.subject,
        amount=g.amount,
        valid_from=g.valid_from,
        valid_until=g.valid_until,
        note=g.note,
        metadata=g.meta,
        external_id=g.external_id,
        carried_from=g.carried_from,
        created_at=g.created_at,
        updated_at=g.updated_at,
    )


def quota_allowance_out(a: QuotaAllowance) -> QuotaAllowanceOut:
    return QuotaAllowanceOut(
        id=a.id,
        quota_id=a.quota_id,
        subject=a.subject,
        amount=a.amount,
        valid_from=a.valid_from,
        pro_rate=a.pro_rate,
        created_at=a.created_at,
        updated_at=a.updated_at,
    )


def role_out(r: Role) -> RoleOut:
    return RoleOut(
        id=r.id,
        name=r.name,
        permissions=list(r.permissions),
        preset=r.preset,  # pyright: ignore[reportArgumentType]
        description=r.description,
        metadata=r.meta,
        external_id=r.external_id,
        created_at=r.created_at,
        updated_at=r.updated_at,
    )


def role_assignment_out(a: RoleAssignment, role: Role | None = None) -> RoleAssignmentOut:
    """`role`: the assignment's role, when the caller has it (a new assignment); else it's loaded."""
    principal = PrincipalOut.model_validate(
        {"kind": a.principal_kind, "id": None if a.principal_kind == "everyone" else a.principal_id}
    )
    return RoleAssignmentOut(
        id=a.id,
        role_id=a.role_id,
        role=role_out(a.role if role is None else role),
        principal=principal,
        workspace_id=a.workspace_id,
        created_at=a.created_at,
        updated_at=a.updated_at,
    )


def webhook_out(w: Webhook) -> WebhookOut:
    """Without the secret, which no output but `WebhookSecretOut` holds."""
    return WebhookOut(
        id=w.id,
        url=w.url,
        events=list(w.events),
        workspace_ids=[uuid.UUID(id) for id in w.workspace_ids],
        include_private=w.include_private,
        active=w.active,
        description=w.description,
        metadata=w.meta,
        external_id=w.external_id,
        secret_rotated_at=w.secret_rotated_at,
        created_at=w.created_at,
        updated_at=w.updated_at,
    )


def webhook_attempt_out(a: WebhookAttempt, *, response: bool) -> WebhookAttemptOut:
    """`response`: whether to show the receiver's answer (M3 spec §7.5)."""
    error_code, error_params = code_of(a.error)
    return WebhookAttemptOut(
        id=a.id,
        webhook_id=a.webhook_id,
        message_id=a.message_id,
        type=a.type,
        attempt=a.attempt,
        attempted_at=a.attempted_at,
        duration_ms=a.duration_ms,
        status_code=a.status_code,
        error=a.error,
        error_code=error_code,
        error_params=error_params,
        response=a.response if response else None,
        succeeded=a.succeeded,
        private=a.private,
    )
