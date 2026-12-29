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
- `osp_products_leave_reminder`: the approval stages of a request whose approvers were reminded (spec §5.4).
- `osp_products_equipment_category`: Equipment's categories (spec §6.2): a resource type and its booking type, both made
  by the product. This row, not what a booking type names, decides what `products.catalogue_manage` may write.
- `osp_products_equipment_item`: the items marked "qualification required" themselves; a category's mark is its row's.
- `osp_products_qualification`: who is qualified for which item or category, and until when.
- `osp_products_equipment_reminder`: the loans whose person was reminded, by due time (spec §6.4).
- `osp_products_booking_link`: a link by which people without an account book an item, or one of a category's (spec
  §6.5), its limits, and its code, sealed so the address can be shown again.
- `osp_products_visit`: what a visitor asked for through a link: the only place their name, email and note are kept.
- `osp_products_link_code`: the hashes of both's codes, a system table, outside the tenant filter: a public route finds
  the tenant there.
- `osp_products_planning_plan`: Planning's workspace, its "Open roles" group, where open roles go, and its hours a
  day (spec §7.1). Read `FOR UPDATE` before a client or project is made or renamed, so names stay unique.
- `osp_products_planning_client`: Planning's clients, each a name and a color (spec §7.1).
- `osp_products_planning_project`: a project's client, dates, status and budget (the quota that is its budget: no other
  quota counting the project is), keyed by its booking type (spec §7.1).
- `osp_products_person_capacity`: the hours a day Planning last gave a person, their working day (spec §7.2), so a
  capacity an admin set otherwise under Advanced is told apart and kept."""

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import Boolean, Date, Index, Integer, Numeric, String, Text, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from open_scheduler.storage import Base, Record, SystemTable
from open_scheduler.storage.types import DecimalType, JSONType, UTCDateTime

__all__ = [
    "BookingLinkRow",
    "DirectoryRow",
    "EquipmentCategoryRow",
    "EquipmentItemRow",
    "EquipmentReminderRow",
    "FormerRow",
    "LeaveAllowanceRow",
    "LeaveDefaultRow",
    "LeaveReminderRow",
    "LinkCodeRow",
    "LinkConflictRow",
    "LocationRow",
    "PeopleCheckRow",
    "PersonCapacityRow",
    "PlanningClientRow",
    "PlanningPlanRow",
    "PlanningProjectRow",
    "QualificationRow",
    "TeamNodeRow",
    "VisitRow",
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


class EquipmentCategoryRow(Record, Base):
    __tablename__ = "osp_products_equipment_category"
    __table_args__ = (
        UniqueConstraint("tenant_id", "resource_type_id", name="uq_osp_products_equipment_category_type"),
    )

    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)  # Equipment's, for what the permission widens
    resource_type_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    booking_type_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    preset: Mapped[str] = mapped_column(String(16))  # what it was made as: "instrument", "loan" or "room"
    qualification_required: Mapped[bool] = mapped_column(Boolean, default=False)


class EquipmentItemRow(Record, Base):
    __tablename__ = "osp_products_equipment_item"
    __table_args__ = (UniqueConstraint("tenant_id", "resource_id", name="uq_osp_products_equipment_item_resource"),)

    resource_id: Mapped[uuid.UUID] = mapped_column(Uuid)  # the item needs a qualification


class QualificationRow(Record, Base):
    __tablename__ = "osp_products_qualification"
    __table_args__ = (
        UniqueConstraint("tenant_id", "user_id", "target_kind", "target_id", name="uq_osp_products_qualification"),
        Index("ix_osp_products_qualification_until", "tenant_id", "valid_until"),
    )

    user_id: Mapped[str] = mapped_column(String(255))
    target_kind: Mapped[str] = mapped_column(String(16))  # "category" (a resource type) or "item" (a resource)
    target_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    valid_until: Mapped[date | None] = mapped_column(Date, nullable=True)  # that day included; None: for good
    reminded_until: Mapped[date | None] = mapped_column(Date, nullable=True)  # the `valid_until` it was reminded of


class EquipmentReminderRow(Record, Base):
    __tablename__ = "osp_products_equipment_reminder"
    __table_args__ = (
        UniqueConstraint("tenant_id", "booking_id", "due_at", name="uq_osp_products_equipment_reminder_due"),
    )

    booking_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    due_at: Mapped[datetime] = mapped_column(UTCDateTime(timezone=True))


class BookingLinkRow(Record, Base):
    __tablename__ = "osp_products_booking_link"
    __table_args__ = (UniqueConstraint("tenant_id", "kind", "target_id", name="uq_osp_products_booking_link_target"),)

    kind: Mapped[str] = mapped_column(String(16))  # "item" (a resource) or "category" (a resource type)
    target_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    code_sealed: Mapped[str] = mapped_column(Text)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    needs_approval: Mapped[bool] = mapped_column(Boolean, default=True)
    max_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)  # the longest booking
    max_days_ahead: Mapped[int | None] = mapped_column(Integer, nullable=True)  # how far ahead one may start
    last_day: Mapped[date | None] = mapped_column(Date, nullable=True)  # the link's, that day included
    privacy_url: Mapped[str | None] = mapped_column(String(500), nullable=True)  # the organization's privacy notice
    created_by: Mapped[str] = mapped_column(String(255))


class VisitRow(Record, Base):
    """`name`, `email` and `note` are null once forgotten; the row itself then stays for a day, for the limits."""

    __tablename__ = "osp_products_visit"
    __table_args__ = (
        UniqueConstraint("tenant_id", "booking_id", name="uq_osp_products_visit_booking"),
        Index("ix_osp_products_visit_link", "tenant_id", "link_id", "created_at"),
        Index("ix_osp_products_visit_email", "tenant_id", "email_key"),
        Index("ix_osp_products_visit_client", "tenant_id", "client"),
    )

    link_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    link_code: Mapped[str] = mapped_column(String(64))  # the hash of the link's code it was asked through
    resource_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    start_at: Mapped[datetime] = mapped_column(UTCDateTime(timezone=True))  # as asked; the booking may be moved since
    end_at: Mapped[datetime] = mapped_column(UTCDateTime(timezone=True))
    amount: Mapped[Decimal | None] = mapped_column(DecimalType, nullable=True)
    locale: Mapped[str] = mapped_column(String(8))
    name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    email: Mapped[str | None] = mapped_column(String(320), nullable=True)
    email_key: Mapped[str | None] = mapped_column(String(320), nullable=True)  # as addresses are compared
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    code_sealed: Mapped[str | None] = mapped_column(Text, nullable=True)
    emailed: Mapped[bool] = mapped_column(Boolean, default=False)  # whether an email to confirm it was due
    confirmed_at: Mapped[datetime | None] = mapped_column(UTCDateTime(timezone=True), nullable=True)
    guest_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)  # whom the booking is for, once made
    booking_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    leaving: Mapped[bool] = mapped_column(Boolean, default=False)  # to be forgotten once the item is back
    client: Mapped[str | None] = mapped_column(String(64), nullable=True)  # a keyed hash from the host, for a day


class LinkCodeRow(SystemTable, Base):
    __tablename__ = "osp_products_link_code"
    __table_args__ = (Index("ix_osp_products_link_code_row", "tenant_id", "row_id"),)

    hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64))
    kind: Mapped[str] = mapped_column(String(8))  # "link" or "visit"
    row_id: Mapped[uuid.UUID] = mapped_column(Uuid)


class PlanningPlanRow(Record, Base):
    __tablename__ = "osp_products_planning_plan"
    __table_args__ = (UniqueConstraint("tenant_id", "workspace_id", name="uq_osp_products_planning_plan_workspace"),)

    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    open_roles_node_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)  # a group node of its tree
    hours_per_day: Mapped[Decimal] = mapped_column(Numeric(12, 4))  # the wizard's: a working day in the plan


class PlanningClientRow(Record, Base):
    __tablename__ = "osp_products_planning_client"
    __table_args__ = (Index("ix_osp_products_planning_client_workspace", "tenant_id", "workspace_id"),)

    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    name: Mapped[str] = mapped_column(String(100))  # unique in the plan, ignoring case and spaces
    color: Mapped[str] = mapped_column(String(7))  # "#rrggbb"


class PlanningProjectRow(Record, Base):
    __tablename__ = "osp_products_planning_project"
    __table_args__ = (
        UniqueConstraint("tenant_id", "booking_type_id", name="uq_osp_products_planning_project_type"),
        Index("ix_osp_products_planning_project_client", "tenant_id", "client_id"),
    )

    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    booking_type_id: Mapped[uuid.UUID] = mapped_column(Uuid)  # the project: a booking type of the kind `project`
    client_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    start: Mapped[date | None] = mapped_column("start_date", Date, nullable=True)  # the plan's days, both included
    end: Mapped[date | None] = mapped_column("end_date", Date, nullable=True)
    status: Mapped[str] = mapped_column(String(16))  # "tentative", "active" or "done"
    budget_quota_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)  # its budget, an hours quota


class PersonCapacityRow(Record, Base):
    __tablename__ = "osp_products_person_capacity"
    __table_args__ = (UniqueConstraint("tenant_id", "person_id", name="uq_osp_products_person_capacity_person"),)

    person_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    hours: Mapped[Decimal] = mapped_column(DecimalType)  # the capacity the plugin last set: their working day
