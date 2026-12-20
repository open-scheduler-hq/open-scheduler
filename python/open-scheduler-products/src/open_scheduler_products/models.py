"""The plugin's tables (M10 spec §4), each under the tenant filter:

- `osp_products_directory`: one row per organization once People is set up: its Person type and first location. Read
  `FOR UPDATE` before every change to People, Locations or the products' trees, so two writers take turns.
- `osp_products_location`: the organization's locations, each a calendar (name, holidays, week, days off, time zone
  live there) and its place in the list.
- `osp_products_team_node`: the group node a product's workspace has for a team, so the sync knows the groups it keeps.
- `osp_products_former`: people removed while they had bookings, anonymized and kept.
- `osp_products_link_conflict`: a person whose Email names an account that already is another resource.
- `osp_products_people_check`: the nightly check's last report."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import Integer, String, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from open_scheduler.storage import Base, Record
from open_scheduler.storage.types import JSONType, UTCDateTime

__all__ = ["DirectoryRow", "FormerRow", "LinkConflictRow", "LocationRow", "PeopleCheckRow", "TeamNodeRow"]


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
