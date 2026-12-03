"""Series of bookings (M2 part C): the series and their resources, and each booking's series and occurrence id.

Existing bookings belong to no series. Downgrading drops the series and keeps every booking: occurrences become
ordinary bookings again.

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-03 03:00:00.000000
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import open_scheduler.storage.types

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def _record_columns() -> tuple[list[sa.Column[Any]], list[sa.Column[Any]]]:
    """The columns every table starts and ends with."""
    first = [sa.Column("id", sa.Uuid(), nullable=False), sa.Column("tenant_id", sa.String(length=64), nullable=False)]
    last = [
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("updated_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
    ]
    return first, last


def _keys(table: str) -> list[sa.Constraint]:
    return [
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{table}")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f(f"uq_{table}_tenant_id_id")),
    ]


def _tenant_fk(table: str, column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=op.f(f"fk_{table}_tenant_id_{column}_{target}"),
    )


def upgrade() -> None:
    utc = open_scheduler.storage.types.UTCDateTime
    first, last = _record_columns()
    op.create_table(
        "os_booking_series",
        *first,
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("booking_type_id", sa.Uuid(), nullable=False),
        sa.Column("rule", sa.String(length=500), nullable=False),
        sa.Column("time_zone", sa.String(length=64), nullable=False),
        sa.Column("start_at", utc(), nullable=False),
        sa.Column("end_at", utc(), nullable=False),
        sa.Column("fields", _json(), nullable=False),
        sa.Column("created_by", sa.String(length=255), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("excluded", _json(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("metadata", _json(), nullable=False),
        sa.Column("external_id", sa.String(length=255), nullable=True),
        *last,
        sa.CheckConstraint("end_at > start_at", name=op.f("ck_os_booking_series_time_range")),
        _tenant_fk("os_booking_series", "workspace_id", "os_workspace"),
        _tenant_fk("os_booking_series", "booking_type_id", "os_booking_type"),
        *_keys("os_booking_series"),
        sa.UniqueConstraint("tenant_id", "external_id", name=op.f("uq_os_booking_series_tenant_id_external_id")),
    )
    op.create_index("ix_os_booking_series_workspace", "os_booking_series", ["tenant_id", "workspace_id"], unique=False)
    op.create_index("ix_os_booking_series_type", "os_booking_series", ["tenant_id", "booking_type_id"], unique=False)

    first, last = _record_columns()
    op.create_table(
        "os_booking_series_resource",
        *first,
        sa.Column("series_id", sa.Uuid(), nullable=False),
        sa.Column("resource_id", sa.Uuid(), nullable=False),
        sa.Column("amount", open_scheduler.storage.types.DecimalType(), nullable=True),
        *last,
        _tenant_fk("os_booking_series_resource", "series_id", "os_booking_series"),
        _tenant_fk("os_booking_series_resource", "resource_id", "os_resource"),
        *_keys("os_booking_series_resource"),
        sa.UniqueConstraint(
            "tenant_id",
            "series_id",
            "resource_id",
            name=op.f("uq_os_booking_series_resource_tenant_id_series_id_resource_id"),
        ),
    )
    op.create_index(
        "ix_os_booking_series_resource_resource",
        "os_booking_series_resource",
        ["tenant_id", "resource_id"],
        unique=False,
    )

    # SQLite rebuilds the table to add a foreign key and checks (batch mode); `migrate()` turns its foreign keys off
    # while it runs.
    with op.batch_alter_table("os_booking") as batch:
        batch.add_column(sa.Column("series_id", sa.Uuid(), nullable=True))
        batch.add_column(sa.Column("recurrence_id", utc(), nullable=True))
        batch.create_foreign_key(
            op.f("fk_os_booking_tenant_id_series_id_os_booking_series"),
            "os_booking_series",
            ["tenant_id", "series_id"],
            ["tenant_id", "id"],
        )
        batch.create_check_constraint(op.f("ck_os_booking_occurrence"), "(series_id IS NULL) = (recurrence_id IS NULL)")
        batch.create_unique_constraint(
            op.f("uq_os_booking_tenant_id_series_id_recurrence_id"), ["tenant_id", "series_id", "recurrence_id"]
        )


def downgrade() -> None:
    with op.batch_alter_table("os_booking") as batch:
        batch.drop_constraint(op.f("uq_os_booking_tenant_id_series_id_recurrence_id"), type_="unique")
        batch.drop_constraint(op.f("ck_os_booking_occurrence"), type_="check")
        batch.drop_constraint(op.f("fk_os_booking_tenant_id_series_id_os_booking_series"), type_="foreignkey")
        batch.drop_column("recurrence_id")
        batch.drop_column("series_id")

    op.drop_index("ix_os_booking_series_resource_resource", table_name="os_booking_series_resource")
    op.drop_table("os_booking_series_resource")
    op.drop_index("ix_os_booking_series_type", table_name="os_booking_series")
    op.drop_index("ix_os_booking_series_workspace", table_name="os_booking_series")
    op.drop_table("os_booking_series")
