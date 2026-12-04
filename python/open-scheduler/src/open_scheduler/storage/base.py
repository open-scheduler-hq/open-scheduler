"""Declarative base and mixins. Our tables live in their own MetaData, next to whatever the host has."""

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import MetaData, String, Text, Uuid
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from ..ids import uuid7
from .types import JSONType, UTCDateTime

__all__ = ["Base", "MainEntity", "Record", "SystemTable", "TenantScoped", "utcnow"]

NAMING_CONVENTION = {
    "pk": "pk_%(table_name)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
    "ix": "ix_%(table_name)s_%(column_0_N_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_N_name)s_%(referred_table_name)s",
}


def utcnow() -> datetime:
    return datetime.now(UTC)


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMING_CONVENTION)


class TenantScoped:
    """Every row belongs to one tenant. The session fills `tenant_id` and filters every query by it."""

    tenant_id: Mapped[str] = mapped_column(String(64), nullable=False, sort_order=-9)


class SystemTable:
    """Marks a plugin's table that the tenant filter doesn't cover (M4 spec §6): rows of no tenant, or of every tenant.
    Read and written in `Database.system_session()`; plugins reach it through `scheduler.system_read()`. A plugin's
    model is either this or `TenantScoped` (usually through `Record`); anything else stops startup."""


class Record(TenantScoped):
    """Columns every table has: a UUIDv7 id and UTC timestamps."""

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid7, sort_order=-10)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow, sort_order=100)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, nullable=False, default=utcnow, onupdate=utcnow, sort_order=101
    )


class MainEntity(Record):
    """Workspaces, resource types, resources, booking types and bookings (spec §2.1)."""

    description: Mapped[str | None] = mapped_column(Text, nullable=True, sort_order=90)
    meta: Mapped[dict[str, Any]] = mapped_column("metadata", JSONType, nullable=False, default=dict, sort_order=91)
    external_id: Mapped[str | None] = mapped_column(String(255), nullable=True, sort_order=92)
