"""The plugin's tables (M10 spec §4), each under the tenant filter:

- `osp_products_directory`: one row per organization once People is set up: its Person type and first location. Read
  `FOR UPDATE` before every change to People, Locations or the products' trees, so two writers take turns.
- `osp_products_location`: the organization's locations, each a calendar (name, holidays, week, days off, time zone
  live there) and its place in the list.
- `osp_products_team_node`: the group node a product's workspace has for a team, so the sync knows the groups it keeps.
- `osp_products_former`: people removed while they had bookings, anonymized and kept.
- `osp_products_link_conflict`: a person whose Email names an account that already is another resource.
- `osp_products_people_check`: the nightly check's last report.
- `osp_products_leave_default`: Leave's default allowance per leave quota and location (M10 spec §5.2).
- `osp_products_leave_allowance`: the person's allowances (`os_quota_allowance` rows) the plugin wrote, and whether
  from the location's default or by hand (`personal`), which it never overwrites.
- `osp_products_leave_reminder`: the approval stages of a request whose approvers were reminded (spec §5.4)."""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import Index, Integer, Numeric, String, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from open_scheduler.storage import Base, Record
from open_scheduler.storage.types import JSONType, UTCDateTime

__all__ = [
    "DirectoryRow",
    "FormerRow",
    "LeaveAllowanceRow",
    "LeaveDefaultRow",
    "LeaveReminderRow",
    "LinkConflictRow",
    "LocationRow",
    "PeopleCheckRow",
    "TeamNodeRow",
]


class DirectoryRow(Record, Base):
    __tablename__ = "osp_products_directory"
    __table_args__ = (UniqueConstraint("tenant_id", name="uq_osp_products_directory_tenant_id"),)

    person_type_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    first_location_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    language: Mapped[str] = mapped_column(String(8), default="en")  # of the names it made and restores


class LocationRow(Record, Base):
    __tablename__ = "osp_products_location"
    __table_args__ = (UniqueConstraint("tenant_id", "calendar_id", name="uq_osp_products_location_calendar"),)

    calendar_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    position: Mapped[int] = mapped_column(Integer, default=0)


class TeamNodeRow(Record, Base):
    __tablename__ = "osp_products_team_node"
    __table_args__ = (UniqueConstraint("tenant_id", "workspace_id", "team", name="uq_osp_products_team_node_team"),)

    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    team: Mapped[str] = mapped_column(String(200))
    node_id: Mapped[uuid.UUID] = mapped_column(Uuid)


class FormerRow(Record, Base):
    __tablename__ = "osp_products_former"
    __table_args__ = (UniqueConstraint("tenant_id", "resource_id", name="uq_osp_products_former_resource"),)

    resource_id: Mapped[uuid.UUID] = mapped_column(Uuid)


class LinkConflictRow(Record, Base):
    __tablename__ = "osp_products_link_conflict"
    __table_args__ = (UniqueConstraint("tenant_id", "resource_id", name="uq_osp_products_link_conflict_resource"),)

    resource_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    user_id: Mapped[str] = mapped_column(String(255))
    found_at: Mapped[datetime] = mapped_column(UTCDateTime)


class PeopleCheckRow(Record, Base):
    __tablename__ = "osp_products_people_check"
    __table_args__ = (UniqueConstraint("tenant_id", name="uq_osp_products_people_check_tenant_id"),)

    ran_at: Mapped[datetime] = mapped_column(UTCDateTime)
    repaired: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, default=list)


class LeaveDefaultRow(Record, Base):
    __tablename__ = "osp_products_leave_default"
    __table_args__ = (
        UniqueConstraint("tenant_id", "quota_id", "location_id", name="uq_osp_products_leave_default_location"),
    )

    quota_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    location_id: Mapped[uuid.UUID] = mapped_column(Uuid)  # the location's calendar id, as `fields.location` holds it
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 4))


class LeaveAllowanceRow(Record, Base):
    __tablename__ = "osp_products_leave_allowance"
    __table_args__ = (
        UniqueConstraint("tenant_id", "allowance_id", name="uq_osp_products_leave_allowance_row"),
        Index("ix_osp_products_leave_allowance_person", "tenant_id", "resource_id", "quota_id"),
    )

    quota_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    resource_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    allowance_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    source: Mapped[str] = mapped_column(String(16))  # "location" or "personal"


class LeaveReminderRow(Record, Base):
    __tablename__ = "osp_products_leave_reminder"
    __table_args__ = (
        UniqueConstraint("tenant_id", "booking_id", "stage", name="uq_osp_products_leave_reminder_stage"),
    )

    booking_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    stage: Mapped[str] = mapped_column(String(64))
    reminded_at: Mapped[datetime] = mapped_column(UTCDateTime(timezone=True))
