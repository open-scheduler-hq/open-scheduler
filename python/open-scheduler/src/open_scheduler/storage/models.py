"""The tables (M1 spec §2.2, M2 spec §2–§6, M3 spec §2–§5). Every table but the event counter has a unique
(tenant_id, id); every foreign key includes tenant_id."""

import datetime as dt
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    ColumnElement,
    Date,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    false,
    func,
    text,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from ..ids import uuid7
from .base import Base, MainEntity, Record, TenantScoped, utcnow
from .types import DecimalType, JSONType, UTCDateTime

__all__ = [
    "ApprovalSubstitute",
    "BlockedPeriod",
    "Booking",
    "BookingResource",
    "BookingSeries",
    "BookingSeriesResource",
    "BookingStatusChange",
    "BookingType",
    "Calendar",
    "Event",
    "EventCounter",
    "Job",
    "KnownUserRow",
    "Quota",
    "QuotaAllowance",
    "QuotaGrant",
    "QuotaUsage",
    "Resource",
    "ResourceType",
    "Role",
    "RoleAssignment",
    "SecretKeyRow",
    "Webhook",
    "WebhookAttempt",
    "Workspace",
    "WorkspaceNode",
]

_STATUSES = "status IN ('requested', 'confirmed', 'declined', 'cancelled')"
_OUT = "checked_out_at IS NOT NULL AND returned_at IS NULL"


def _in_order(id: Mapped[uuid.UUID]) -> ColumnElement[uuid.UUID]:
    """By id, for a relationship's rows, hidden from SQLite's planner: to have them sorted it would read the whole
    tenant's by the index on (tenant, id), instead of finding the few by their parent and sorting those."""
    return func.coalesce(id, id)


def _tenant_fk(column: str, target: str) -> ForeignKeyConstraint:
    return ForeignKeyConstraint(["tenant_id", column], [f"{target}.tenant_id", f"{target}.id"])


def _keys(*, main: bool) -> tuple[UniqueConstraint, ...]:
    keys = (UniqueConstraint("tenant_id", "id"),)
    return (*keys, UniqueConstraint("tenant_id", "external_id")) if main else keys


class Workspace(MainEntity, Base):
    __tablename__ = "os_workspace"
    __table_args__ = (*_keys(main=True), UniqueConstraint("tenant_id", "product"))

    name: Mapped[str] = mapped_column(String(200))
    time_zone: Mapped[str] = mapped_column(String(64), default="UTC", server_default="UTC")
    # The defaults its elements start with (M8 spec §5.2): a JSON object of at most 4 KiB.
    views: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict, server_default="{}")
    # The product whose workspace it is (M10 spec §2.2), set only by activation; one per product and tenant.
    product: Mapped[str | None] = mapped_column(String(64), nullable=True)


class Calendar(MainEntity, Base):
    """When something works (M2 spec §3.1). Belongs to the tenant, like resources; may inherit from a parent."""

    __tablename__ = "os_calendar"
    __table_args__ = (
        *_keys(main=True),
        _tenant_fk("parent_id", "os_calendar"),
        Index("ix_os_calendar_parent", "tenant_id", "parent_id"),
    )

    name: Mapped[str] = mapped_column(String(200))
    parent_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    time_zone: Mapped[str | None] = mapped_column(String(64), nullable=True)
    weeks: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, default=list)
    holidays: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, default=list)
    exceptions: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, default=list)


class ResourceType(MainEntity, Base):
    __tablename__ = "os_resource_type"
    __table_args__ = (
        *_keys(main=True),
        _tenant_fk("calendar_id", "os_calendar"),
        Index("ix_os_resource_type_calendar", "tenant_id", "calendar_id"),
    )

    name: Mapped[str] = mapped_column(String(200))
    capacity_unit: Mapped[str] = mapped_column(String(20))
    # By locale, `{"en": {"one": "unit", "other": "units"}}`; `{}`: `capacity_unit` is the one text for everyone.
    capacity_unit_texts: Mapped[dict[str, dict[str, str]]] = mapped_column(JSONType, default=dict, server_default="{}")
    default_capacity: Mapped[Decimal] = mapped_column(DecimalType)
    field_defs: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, default=list)
    calendar_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    # Its rows are people (M3 spec §2.3): one not linked to a user is someone else, and their `active_until` is private.
    people: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())


class Resource(MainEntity, Base):
    __tablename__ = "os_resource"
    __table_args__ = (
        *_keys(main=True),
        _tenant_fk("resource_type_id", "os_resource_type"),
        _tenant_fk("calendar_id", "os_calendar"),
        Index("ix_os_resource_type", "tenant_id", "resource_type_id"),
        Index("ix_os_resource_calendar", "tenant_id", "calendar_id"),
        UniqueConstraint("tenant_id", "user_id"),
    )

    resource_type_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    name: Mapped[str] = mapped_column(String(200))
    capacity: Mapped[Decimal] = mapped_column(DecimalType)
    fields: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict)
    calendar_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    # The user this resource is, for rows that are people (M3 spec §2.1); at most one resource per user.
    user_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # The last day it's active (M10 spec §3.15): the timeline leaves it out after it unless asked; null: no end.
    active_until: Mapped[dt.date | None] = mapped_column(Date, nullable=True)

    resource_type: Mapped[ResourceType] = relationship(
        primaryjoin="ResourceType.id == foreign(Resource.resource_type_id)", lazy="joined", viewonly=True
    )


class WorkspaceNode(Record, Base):
    """One node of a workspace's own tree: a resource or a group label (exactly one of the two)."""

    __tablename__ = "os_workspace_node"
    __table_args__ = (
        *_keys(main=False),
        _tenant_fk("workspace_id", "os_workspace"),
        _tenant_fk("parent_id", "os_workspace_node"),
        _tenant_fk("resource_id", "os_resource"),
        UniqueConstraint("tenant_id", "workspace_id", "resource_id"),
        CheckConstraint("(resource_id IS NULL) <> (label IS NULL)", name="resource_or_label"),
        Index("ix_os_workspace_node_parent", "tenant_id", "workspace_id", "parent_id", "position"),
        Index("ix_os_workspace_node_resource", "tenant_id", "resource_id"),
    )

    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    parent_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    resource_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    label: Mapped[str | None] = mapped_column(String(200), nullable=True)
    position: Mapped[int] = mapped_column(Integer)


class BookingType(MainEntity, Base):
    __tablename__ = "os_booking_type"
    __table_args__ = (
        *_keys(main=True),
        _tenant_fk("workspace_id", "os_workspace"),
        CheckConstraint("blocks IN ('everywhere', 'shared', 'workspace')", name="blocks"),
        CheckConstraint("on_conflict IN ('reject', 'warn')", name="on_conflict"),
        CheckConstraint("granularity IN ('any', 'minute', 'half_day', 'day')", name="granularity"),
        CheckConstraint("minute_step BETWEEN 1 AND 1440", name="minute_step"),
        CheckConstraint("approval IN ('none', 'required')", name="approval"),
        CheckConstraint("privacy IN ('public', 'private')", name="privacy"),
        CheckConstraint("handover IN ('none', 'staff', 'self')", name="handover"),
        CheckConstraint("NOT prototype OR kind <> ''", name="prototype_kind"),  # M10 spec §3.6
        Index("ix_os_booking_type_workspace", "tenant_id", "workspace_id"),
        Index(
            "uq_os_booking_type_prototype",
            "tenant_id",
            "workspace_id",
            "kind",
            unique=True,
            sqlite_where=text("prototype"),
            postgresql_where=text("prototype"),
        ),
    )

    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    name: Mapped[str] = mapped_column(String(200))
    color: Mapped[str] = mapped_column(String(7))
    field_defs: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, default=list)
    blocks: Mapped[str] = mapped_column(String(16))
    default_amount: Mapped[Decimal | None] = mapped_column(DecimalType, nullable=True)
    on_conflict: Mapped[str] = mapped_column(String(16))
    granularity: Mapped[str] = mapped_column(String(16), default="any", server_default="any")
    minute_step: Mapped[int] = mapped_column(Integer, default=1, server_default=text("1"))
    rules: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, default=list, server_default="[]")
    approval: Mapped[str] = mapped_column(String(16), default="none", server_default="none")
    # The approval stages, in order (M8 spec §3.1): kept whatever `approval` is, used while it's `required`.
    approval_stages: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, default=list, server_default="[]")
    privacy: Mapped[str] = mapped_column(String(16), default="public", server_default="public")
    private_label: Mapped[str] = mapped_column(String(200), default="", server_default="")
    # Who checks its bookings out and in (M8 spec §5.1): `none`, `staff` (holders of booking.handover) or `self`.
    handover: Mapped[str] = mapped_column(String(16), default="none", server_default="none")
    # Staffing (M8 spec §7): may its bookings be tentative; a free-text group for filters; closed to new bookings.
    tentative: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    category: Mapped[str | None] = mapped_column(String(100), nullable=True)
    archived: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    # What a host or plugin tells its types apart by (M10 spec §3.6), "" for none, and the kind's prototype.
    kind: Mapped[str] = mapped_column(String(40), default="", server_default="")
    prototype: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    # The resource types it may book (M10 spec §3.6), as id strings; empty: any.
    resource_type_ids: Mapped[list[str]] = mapped_column(JSONType, default=list, server_default="[]")


class BlockedPeriod(MainEntity, Base):
    """A time in which a workspace takes no bookings of some types on some parts of its tree (M2 spec §4.4).

    `booking_type_ids` and `node_ids` are JSON lists of id strings; empty means every type and the whole tree.
    """

    __tablename__ = "os_blocked_period"
    __table_args__ = (
        *_keys(main=True),
        _tenant_fk("workspace_id", "os_workspace"),
        CheckConstraint("end_at > start_at", name="time_range"),
        CheckConstraint("on_violation IN ('reject', 'warn')", name="on_violation"),
        Index("ix_os_blocked_period_workspace_start", "tenant_id", "workspace_id", "start_at"),
        Index("ix_os_blocked_period_end", "tenant_id", "end_at"),
    )

    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    name: Mapped[str] = mapped_column(String(200))
    start_at: Mapped[datetime] = mapped_column(UTCDateTime)
    end_at: Mapped[datetime] = mapped_column(UTCDateTime)
    booking_type_ids: Mapped[list[str]] = mapped_column(JSONType, default=list)
    node_ids: Mapped[list[str]] = mapped_column(JSONType, default=list)
    on_violation: Mapped[str] = mapped_column(String(16))


class BookingSeries(MainEntity, Base):
    """A booking that repeats: a template and a rule, expanded into ordinary bookings, its occurrences (M2 spec §7.1).

    `start_at` and `end_at` are the first occurrence's; their local times in `time_zone` set the pattern. `excluded` is
    a sorted JSON list of the occurrences taken out of the series: their `recurrence_id`s as UTC ISO 8601 strings.
    """

    __tablename__ = "os_booking_series"
    __table_args__ = (
        *_keys(main=True),
        _tenant_fk("workspace_id", "os_workspace"),
        _tenant_fk("booking_type_id", "os_booking_type"),
        CheckConstraint("end_at > start_at", name="time_range"),
        Index("ix_os_booking_series_workspace", "tenant_id", "workspace_id"),
        Index("ix_os_booking_series_type", "tenant_id", "booking_type_id"),
    )

    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    booking_type_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    rule: Mapped[str] = mapped_column(String(500))
    time_zone: Mapped[str] = mapped_column(String(64))
    start_at: Mapped[datetime] = mapped_column(UTCDateTime)
    end_at: Mapped[datetime] = mapped_column(UTCDateTime)
    fields: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict)
    created_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    booked_for: Mapped[str | None] = mapped_column(String(255), nullable=True)  # M3 spec §2.2
    version: Mapped[int] = mapped_column(Integer, default=1)
    excluded: Mapped[list[str]] = mapped_column(JSONType, default=list)
    tentative: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())  # M8 spec §7.1

    allocations: Mapped[list["BookingSeriesResource"]] = relationship(
        primaryjoin="BookingSeries.id == foreign(BookingSeriesResource.series_id)",
        back_populates="series",
        cascade="all, delete-orphan",
        lazy="selectin",
        order_by=lambda: _in_order(BookingSeriesResource.id),
    )
    booking_type: Mapped[BookingType] = relationship(
        primaryjoin="BookingType.id == foreign(BookingSeries.booking_type_id)", lazy="select", viewonly=True
    )


class BookingSeriesResource(Record, Base):
    """One resource of a series' template. `amount` None means the resource's full capacity."""

    __tablename__ = "os_booking_series_resource"
    __table_args__ = (
        *_keys(main=False),
        _tenant_fk("series_id", "os_booking_series"),
        _tenant_fk("resource_id", "os_resource"),
        UniqueConstraint("tenant_id", "series_id", "resource_id"),
        Index("ix_os_booking_series_resource_resource", "tenant_id", "resource_id"),
    )

    series_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    resource_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    amount: Mapped[Decimal | None] = mapped_column(DecimalType, nullable=True)

    series: Mapped[BookingSeries] = relationship(
        primaryjoin="BookingSeries.id == foreign(BookingSeriesResource.series_id)", back_populates="allocations"
    )


class Booking(MainEntity, Base):
    """A booking. An occurrence of a series has `series_id` and `recurrence_id`, its start as the rule produced it,
    which keeps identifying it after it's moved (M2 spec §7.1)."""

    __tablename__ = "os_booking"
    __table_args__ = (
        *_keys(main=True),
        _tenant_fk("workspace_id", "os_workspace"),
        _tenant_fk("booking_type_id", "os_booking_type"),
        _tenant_fk("series_id", "os_booking_series"),
        CheckConstraint("end_at > start_at", name="time_range"),
        CheckConstraint(_STATUSES, name="status"),
        CheckConstraint("(series_id IS NULL) = (recurrence_id IS NULL)", name="occurrence"),
        UniqueConstraint("tenant_id", "series_id", "recurrence_id"),
        Index("ix_os_booking_workspace_start", "tenant_id", "workspace_id", "start_at"),
        Index("ix_os_booking_end", "tenant_id", "end_at"),
        Index("ix_os_booking_type", "tenant_id", "booking_type_id"),
        Index("ix_os_booking_status", "tenant_id", "workspace_id", "status"),
        Index("ix_os_booking_booked_for", "tenant_id", "booked_for"),
        Index("ix_os_booking_created_by", "tenant_id", "created_by"),  # "mine" across workspaces (M7 spec §3.5)
        # Loans that are out, for the overdue schedule (M8 spec §5.1): a partial index, on both databases.
        Index(
            "ix_os_booking_out",
            "tenant_id",
            "end_at",
            sqlite_where=text(_OUT),
            postgresql_where=text(_OUT),
        ),
    )

    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    booking_type_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    start_at: Mapped[datetime] = mapped_column(UTCDateTime)
    end_at: Mapped[datetime] = mapped_column(UTCDateTime)
    fields: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict)
    created_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # The user the booking is for, or None for nobody (M3 spec §2.2).
    booked_for: Mapped[str | None] = mapped_column(String(255), nullable=True)
    version: Mapped[int] = mapped_column(Integer, default=1)
    status: Mapped[str] = mapped_column(String(16), default="confirmed", server_default="confirmed")
    # The key of the stage a request waits at (M8 spec §3.1); None unless `status` is `requested`.
    approval_stage: Mapped[str | None] = mapped_column(String(64), nullable=True)
    series_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    recurrence_id: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Handover (M8 spec §5.1), a state beside the status: when and by whom it was checked out and returned, and when
    # its `booking.overdue` event went out (cleared when its end moves later).
    checked_out_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    checked_out_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    returned_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    returned_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    overdue_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Not yet firm (M8 spec §7.1): a flag beside the status, which counts like any active booking.
    tentative: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())

    allocations: Mapped[list["BookingResource"]] = relationship(
        primaryjoin="Booking.id == foreign(BookingResource.booking_id)",
        back_populates="booking",
        cascade="all, delete-orphan",
        lazy="selectin",
        order_by=lambda: _in_order(BookingResource.id),
    )
    booking_type: Mapped[BookingType] = relationship(
        primaryjoin="BookingType.id == foreign(Booking.booking_type_id)", lazy="select", viewonly=True
    )


class BookingResource(Record, Base):
    """One resource of a booking. `amount` None means the resource's full capacity."""

    __tablename__ = "os_booking_resource"
    __table_args__ = (
        *_keys(main=False),
        _tenant_fk("booking_id", "os_booking"),
        _tenant_fk("resource_id", "os_resource"),
        UniqueConstraint("tenant_id", "booking_id", "resource_id"),
        Index("ix_os_booking_resource_resource", "tenant_id", "resource_id"),
    )

    booking_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    resource_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    amount: Mapped[Decimal | None] = mapped_column(DecimalType, nullable=True)

    booking: Mapped[Booking] = relationship(
        primaryjoin="Booking.id == foreign(BookingResource.booking_id)", back_populates="allocations"
    )


class BookingStatusChange(Record, Base):
    """One entry of a booking's history: the status it got, who gave it and why (M2 spec §5.3)."""

    __tablename__ = "os_booking_status_change"
    __table_args__ = (
        *_keys(main=False),
        _tenant_fk("booking_id", "os_booking"),
        CheckConstraint(_STATUSES, name="status"),
        CheckConstraint("handover IS NULL OR handover IN ('check_out', 'return')", name="handover"),
        Index("ix_os_booking_status_change_booking", "tenant_id", "booking_id"),
    )

    booking_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    status: Mapped[str] = mapped_column(String(16))
    comment: Mapped[str | None] = mapped_column(String(2000), nullable=True)
    user_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # The approval stage the action was at, and whom a substitute acted for (M8 spec §3.1, §3.3). A stage approval
    # that doesn't confirm the booking is an entry with status `requested` and the stage done.
    stage: Mapped[str | None] = mapped_column(String(64), nullable=True)
    on_behalf_of: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # `check_out` or `return` for a handover entry (M8 spec §5.1), which keeps the booking's status; else None.
    handover: Mapped[str | None] = mapped_column(String(16), nullable=True)


class ApprovalSubstitute(Record, Base):
    """Someone who approves for a user while they're away (M8 spec §3.3): from `start_date` to `end_date`, both
    included, in each workspace's zone; in `workspace_id`, or in every workspace of the tenant when it's None."""

    __tablename__ = "os_approval_substitute"
    __table_args__ = (
        *_keys(main=False),
        _tenant_fk("workspace_id", "os_workspace"),
        CheckConstraint("end_date >= start_date", name="date_range"),
        Index("ix_os_approval_substitute_substitute", "tenant_id", "substitute_id", "end_date"),
        Index("ix_os_approval_substitute_user", "tenant_id", "user_id", "end_date"),
    )

    user_id: Mapped[str] = mapped_column(String(255))
    substitute_id: Mapped[str] = mapped_column(String(255))
    workspace_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    start_date: Mapped[dt.date] = mapped_column(Date)
    end_date: Mapped[dt.date] = mapped_column(Date)
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(255), nullable=True)


class Quota(MainEntity, Base):
    """How much of some booking types a resource, a user, a group or the workspace may use per period (M2 spec §6.1).

    `booking_type_ids` is a JSON list of id strings, `group_ids` one of the host's group ids: the groups a quota
    `per: group` covers (M8 spec §14.9). It's empty for every other quota, and for one whose groups were all deleted.
    `counted_days` holds the days a type counts on, for one that doesn't always (`engine.counted_days`): by its id, a
    list of `[first day, last day]`, null for no bound. A type that's in it but no longer in `booking_type_ids` left the
    quota on a day, and counts before that.
    """

    __tablename__ = "os_quota"
    __table_args__ = (
        *_keys(main=True),
        _tenant_fk("workspace_id", "os_workspace"),
        CheckConstraint("unit IN ('days', 'hours', 'working_hours', 'bookings')", name="unit"),
        CheckConstraint("per IN ('resource', 'user', 'group', 'workspace')", name="per"),
        CheckConstraint("period IN ('year', 'quarter', 'month', 'week', 'day', 'none')", name="period"),
        CheckConstraint("year_start_month BETWEEN 1 AND 12", name="year_start_month"),
        CheckConstraint("on_exceed IN ('reject', 'warn')", name="on_exceed"),
        CheckConstraint("weight IN ('time', 'share')", name="weight"),
        CheckConstraint("balances IN ('everyone', 'own')", name="balances"),
        Index("ix_os_quota_workspace", "tenant_id", "workspace_id"),
    )

    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    name: Mapped[str] = mapped_column(String(200))
    booking_type_ids: Mapped[list[str]] = mapped_column(JSONType, default=list)
    counted_days: Mapped[dict[str, list[list[str | None]]]] = mapped_column(JSONType, default=dict, server_default="{}")
    unit: Mapped[str] = mapped_column(String(16))
    per: Mapped[str] = mapped_column(String(16))
    group_ids: Mapped[list[str]] = mapped_column(JSONType, default=list, server_default="[]")
    period: Mapped[str] = mapped_column(String(16))
    year_start_month: Mapped[int] = mapped_column(Integer, default=1)
    allowance: Mapped[Decimal | None] = mapped_column(DecimalType, nullable=True)
    on_exceed: Mapped[str] = mapped_column(String(16))
    carry_over: Mapped[dict[str, Any] | None] = mapped_column(JSONType, nullable=True)  # M8 spec §4.2
    pro_rate: Mapped[dict[str, Any] | None] = mapped_column(JSONType, nullable=True)  # M8 spec §4.3
    weight: Mapped[str] = mapped_column(String(16), default="time", server_default="time")  # M8 spec §4.4
    balances: Mapped[str] = mapped_column(String(16), default="everyone", server_default="everyone")  # M8 spec §4.5
    prototype: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())  # M10 spec §3.6

    @property
    def counted_type_ids(self) -> list[str]:
        """The types it counts on some day: `booking_type_ids`, then those that left it as of a day."""
        return list(dict.fromkeys([*self.booking_type_ids, *sorted(self.counted_days)]))


class QuotaAllowance(Record, Base):
    """A subject's own allowance per period, from the period that contains `valid_from` on (M2 spec §6.3). `subject`
    is a resource, user or group id, or `""` for the workspace."""

    __tablename__ = "os_quota_allowance"
    __table_args__ = (
        *_keys(main=False),
        _tenant_fk("quota_id", "os_quota"),
        UniqueConstraint("tenant_id", "quota_id", "subject", "valid_from"),
    )

    quota_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    subject: Mapped[str] = mapped_column(String(255))
    amount: Mapped[Decimal] = mapped_column(DecimalType)
    valid_from: Mapped[dt.date] = mapped_column(Date)
    pro_rate: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())  # M8 spec §4.3


class QuotaGrant(Record, Base):
    """Extra amount for a subject from `valid_from` to `valid_until` (both included); negative: a deduction (M2 spec
    §6.3)."""

    __tablename__ = "os_quota_grant"
    __table_args__ = (
        *_keys(main=False),
        _tenant_fk("quota_id", "os_quota"),
        UniqueConstraint("tenant_id", "external_id"),
        CheckConstraint("valid_until IS NULL OR valid_until >= valid_from", name="valid_range"),
        Index("ix_os_quota_grant_subject", "tenant_id", "quota_id", "subject"),
        UniqueConstraint("tenant_id", "quota_id", "subject", "carried_from"),  # one carry-over per period (§4.2)
    )

    quota_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    subject: Mapped[str] = mapped_column(String(255))
    amount: Mapped[Decimal] = mapped_column(DecimalType)
    valid_from: Mapped[dt.date] = mapped_column(Date)
    valid_until: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    note: Mapped[str | None] = mapped_column(String(2000), nullable=True)
    meta: Mapped[dict[str, Any]] = mapped_column("metadata", JSONType, nullable=False, default=dict)
    external_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    carried_from: Mapped[dt.date | None] = mapped_column(Date, nullable=True)  # the period's first day (M8 §4.2)


class QuotaUsage(Record, Base):
    """What a booking uses of a quota for one subject on one local date, as computed when it was written (M2 spec
    §6.2)."""

    __tablename__ = "os_quota_usage"
    __table_args__ = (
        *_keys(main=False),
        _tenant_fk("quota_id", "os_quota"),
        _tenant_fk("booking_id", "os_booking"),
        Index("ix_os_quota_usage_subject_date", "tenant_id", "quota_id", "subject", "date"),
        Index("ix_os_quota_usage_booking", "tenant_id", "booking_id"),
    )

    quota_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    subject: Mapped[str] = mapped_column(String(255))
    booking_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    date: Mapped[dt.date] = mapped_column(Date)
    amount: Mapped[Decimal] = mapped_column(DecimalType)


class Role(MainEntity, Base):
    """A named set of permissions (M3 spec §3.2). `preset` names the built-in role it was created as, if any;
    `preset_permissions`, every permission its preset has given it, when it was created or caught up since (M4 spec
    §5.2), None for the tenant's own roles."""

    __tablename__ = "os_role"
    __table_args__ = (
        *_keys(main=True),
        UniqueConstraint("tenant_id", "name"),
        UniqueConstraint("tenant_id", "preset"),
    )

    name: Mapped[str] = mapped_column(String(200))
    permissions: Mapped[list[str]] = mapped_column(JSONType, default=list)
    preset: Mapped[str | None] = mapped_column(String(32), nullable=True)
    preset_permissions: Mapped[list[str] | None] = mapped_column(JSONType, nullable=True)


class RoleAssignment(Record, Base):
    """A role given to a user, a group or everyone, in one workspace or tenant-wide (`workspace_id` None) (M3 spec
    §3.2). `principal_id` is empty for everyone, so a role is given to everyone once per scope."""

    __tablename__ = "os_role_assignment"
    __table_args__ = (
        *_keys(main=False),
        _tenant_fk("role_id", "os_role"),
        _tenant_fk("workspace_id", "os_workspace"),
        CheckConstraint("principal_kind IN ('user', 'group', 'everyone')", name="principal_kind"),
        CheckConstraint("(principal_kind = 'everyone') = (principal_id = '')", name="principal_id"),
        # In a workspace; tenant-wide ones need the partial index, since NULLs never clash in a unique constraint.
        UniqueConstraint("tenant_id", "role_id", "principal_kind", "principal_id", "workspace_id"),
        Index(
            "uq_os_role_assignment_tenant_wide",
            "tenant_id",
            "role_id",
            "principal_kind",
            "principal_id",
            unique=True,
            sqlite_where=text("workspace_id IS NULL"),
            postgresql_where=text("workspace_id IS NULL"),
        ),
        Index("ix_os_role_assignment_principal", "tenant_id", "principal_kind", "principal_id"),
        Index("ix_os_role_assignment_workspace", "tenant_id", "workspace_id"),
        Index("ix_os_role_assignment_role", "tenant_id", "role_id"),
    )

    role_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    principal_kind: Mapped[str] = mapped_column(String(16))
    principal_id: Mapped[str] = mapped_column(String(255), default="")
    workspace_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)

    role: Mapped[Role] = relationship(
        primaryjoin="Role.id == foreign(RoleAssignment.role_id)", lazy="selectin", viewonly=True
    )


class Event(TenantScoped, Base):
    """One changed record in the tenant's event log (M3 spec §5.1). `seq` is its position in the tenant's log, gapless
    and in commit order. `data` is the record's API output after the change (before it, for `deleted`); `changes` each
    changed property's previous value; `facts` what filtering needs without another query, never shown. `write_id` is
    the same for every event of one write (M7 spec §2.1); events from before migration 0011 have none."""

    __tablename__ = "os_event"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id"),
        UniqueConstraint("tenant_id", "seq"),
        Index("ix_os_event_occurred_at", "tenant_id", "occurred_at"),
        Index("ix_os_event_write_id", "tenant_id", "write_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid7, sort_order=-10)
    seq: Mapped[int] = mapped_column(BigInteger)
    type: Mapped[str] = mapped_column(String(64))
    occurred_at: Mapped[datetime] = mapped_column(UTCDateTime)
    actor: Mapped[str] = mapped_column(String(255))
    workspace_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)  # no foreign key: it may be gone
    subject_kind: Mapped[str] = mapped_column(String(32))
    subject_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    data: Mapped[dict[str, Any]] = mapped_column(JSONType)
    changes: Mapped[dict[str, Any] | None] = mapped_column(JSONType, nullable=True)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    overridden: Mapped[list[str]] = mapped_column(JSONType, default=list)
    facts: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict)
    write_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    # The plugin the write was made through for the user (`session.as_plugin()`, M10 spec §3.3); null for none.
    via: Mapped[str | None] = mapped_column(String(32), nullable=True)


class EventCounter(Base):
    """Each tenant's last seq and how far its log is pruned (M3 spec §5.1, §5.4). A system table: the tenant filter
    doesn't touch it, and only the counter statement and pruning do."""

    __tablename__ = "os_event_counter"

    tenant_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    last_seq: Mapped[int] = mapped_column(BigInteger, default=0)
    pruned_through: Mapped[int] = mapped_column(BigInteger, default=0)


class Job(Base):
    """Work for later, of any tenant (M3 spec §7.1). A system table, like the event counter: the tenant filter doesn't
    touch it, so a worker claims every tenant's due jobs at once, and each job runs in a session of its own tenant.
    Only queueing, the worker and pruning touch it. `attempts` counts the claims, and names the current one; a tenant's
    jobs with the same `lane` run one at a time."""

    __tablename__ = "os_job"
    __table_args__ = (
        CheckConstraint("status IN ('queued', 'running', 'done', 'failed')", name="status"),
        Index("ix_os_job_due", "status", "run_at"),
        Index("ix_os_job_lane", "lane", "status", "run_at"),
        Index("ix_os_job_key", "key", unique=True),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid7)
    tenant_id: Mapped[str] = mapped_column(String(64))
    kind: Mapped[str] = mapped_column(String(64))
    lane: Mapped[str | None] = mapped_column(String(255), nullable=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict)
    run_at: Mapped[datetime] = mapped_column(UTCDateTime)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String(16), default="queued")
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    locked_until: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    key: Mapped[str | None] = mapped_column(String(200), nullable=True)  # a schedule's slot (M8 spec §4.1): once


class KnownUserRow(Base):
    """A user that tokens showed (M6 spec §2.5), one row per tenant and user: their name and groups from the newest
    token seen (`issued_at`), and when they were last seen. A system table, like the jobs: the tenant filter doesn't
    touch it; `KnownUsers` writes it outside any tenant and names the tenant in every statement."""

    __tablename__ = "os_known_user"
    __table_args__ = (Index("ix_os_known_user_seen_at", "seen_at"),)

    tenant_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(255), primary_key=True)
    display_name: Mapped[str] = mapped_column(String(255), default="")
    groups: Mapped[list[str]] = mapped_column(JSONType, default=list)
    issued_at: Mapped[datetime] = mapped_column(UTCDateTime)
    seen_at: Mapped[datetime] = mapped_column(UTCDateTime)


class SecretKeyRow(Base):
    """The fingerprint of the host's secret key (M9 spec §2.5): one row, seeded by the migration with no fingerprint,
    which the first start fills, so a process started with another key refuses instead of failing to open what it
    finds. Of the instance, not of a tenant: read and written outside the tenant filter."""

    __tablename__ = "os_secret_key"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    fingerprint: Mapped[str | None] = mapped_column(String(32), nullable=True)
    set_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class Webhook(MainEntity, Base):
    """Where the tenant's events go (M3 spec §7.3): `events` are patterns (`*`, `booking.*`, `booking.approved`), and
    `workspace_ids` empty means every event, also those of no workspace. `secret` signs the deliveries; no output
    holds it. It is kept sealed with the host's key (M9 spec §2.5; `service.webhooks.SECRET_COLUMN`), or as it was shown
    (`whsec_…`) where the host has no key."""

    __tablename__ = "os_webhook"
    __table_args__ = _keys(main=True)

    url: Mapped[str] = mapped_column(String(2048))
    events: Mapped[list[str]] = mapped_column(JSONType, default=lambda: ["*"])
    workspace_ids: Mapped[list[str]] = mapped_column(JSONType, default=list)
    include_private: Mapped[bool] = mapped_column(Boolean, default=False)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    secret: Mapped[str] = mapped_column(Text)
    secret_rotated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class Notice(Record, Base):
    """Something people should hear about (M7 spec §2.2), made from one event by one notice kind: at most one per
    event and kind. It holds ids, never a copy of the booking; `values` are its kind's own values for its texts, and
    of a booking's or series' notice the ids of its resources then (`service.notice_views.RESOURCES`).
    `event_seq` orders the inbox; `created_at` is when it was made, which retention counts from."""

    __tablename__ = "os_notice"
    __table_args__ = (
        *_keys(main=False),
        UniqueConstraint("tenant_id", "event_id", "kind"),
        Index("ix_os_notice_created_at", "tenant_id", "created_at"),
    )

    kind: Mapped[str] = mapped_column(String(64))
    workspace_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)  # no foreign key: it may be gone
    subject_kind: Mapped[str] = mapped_column(String(32))
    subject_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    event_id: Mapped[uuid.UUID] = mapped_column(Uuid)  # no foreign key: events are pruned on their own schedule
    event_seq: Mapped[int] = mapped_column(BigInteger)
    write_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    actor: Mapped[str] = mapped_column(String(255))
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    values: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict)


class NoticeRecipient(Record, Base):
    """One recipient of a notice (M7 spec §2.6): `inbox`, whether it's in their inbox (their preferences may leave it
    out); `read_at`, when they marked it read. `deleted`, once the notice's booking or series is deleted: what it may
    tell them of it (`service.notice_views.Deleted`), only if they could see it as it was deleted, decided then (M7
    spec §2.5, amended 2026-12-22), and never more than they could see. Deleted with its notice."""

    __tablename__ = "os_notice_recipient"
    __table_args__ = (
        *_keys(main=False),
        _tenant_fk("notice_id", "os_notice"),
        UniqueConstraint("tenant_id", "notice_id", "user_id"),
        Index("ix_os_notice_recipient_user", "tenant_id", "user_id", "read_at"),
    )

    notice_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    user_id: Mapped[str] = mapped_column(String(255))
    inbox: Mapped[bool] = mapped_column(Boolean, default=True)
    read_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    deleted: Mapped[dict[str, Any] | None] = mapped_column(JSONType, nullable=True)


class WebhookAttempt(Record, Base):
    """One try at delivering a message to a webhook (M3 spec §7.5): its time and duration, the status code or the error,
    and the first 1 KiB of the answer. Kept 30 days; deleted with its webhook."""

    __tablename__ = "os_webhook_attempt"
    __table_args__ = (
        *_keys(main=False),
        _tenant_fk("webhook_id", "os_webhook"),
        Index("ix_os_webhook_attempt_webhook", "tenant_id", "webhook_id", "attempted_at"),
    )

    webhook_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    message_id: Mapped[uuid.UUID] = mapped_column(Uuid)  # the event's id, or a ping's
    type: Mapped[str] = mapped_column(String(64))
    attempt: Mapped[int] = mapped_column(Integer)
    attempted_at: Mapped[datetime] = mapped_column(UTCDateTime)
    duration_ms: Mapped[int] = mapped_column(Integer)
    status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    response: Mapped[str] = mapped_column(Text, default="")
    succeeded: Mapped[bool] = mapped_column(Boolean, default=False)
    private: Mapped[bool] = mapped_column(Boolean, default=False)  # the message held private data (`include_private`)


class File(Record, Base):
    """A picture (M8 spec §6.1): its bytes are in the host's `FileStore` under `file_key(tenant, id)`, its type and
    size are what its bytes said (`engine.images`). Never changed once made; `files.cleanup` removes it when no
    resource's `image` field has named it for a day."""

    __tablename__ = "os_file"
    __table_args__ = (*_keys(main=False), Index("ix_os_file_created", "tenant_id", "created_at"))

    content_type: Mapped[str] = mapped_column(String(32))
    size: Mapped[int] = mapped_column(Integer)
    width: Mapped[int] = mapped_column(Integer)
    height: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    created_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
