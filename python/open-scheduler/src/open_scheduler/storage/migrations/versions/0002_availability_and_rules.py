"""Availability and rules: calendars, blocked periods, workspace zones, booking-type granularity and rules (M2 part A).

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-02 20:00:00.000000
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import open_scheduler.storage.types

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def _main_columns() -> list[sa.Column[Any]]:
    return [
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("metadata", _json(), nullable=False),
        sa.Column("external_id", sa.String(length=255), nullable=True),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("updated_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
    ]


def upgrade() -> None:
    op.create_table(
        "os_calendar",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("parent_id", sa.Uuid(), nullable=True),
        sa.Column("time_zone", sa.String(length=64), nullable=True),
        sa.Column("weeks", _json(), nullable=False),
        sa.Column("holidays", _json(), nullable=False),
        sa.Column("exceptions", _json(), nullable=False),
        *_main_columns(),
        sa.ForeignKeyConstraint(
            ["tenant_id", "parent_id"],
            ["os_calendar.tenant_id", "os_calendar.id"],
            name=op.f("fk_os_calendar_tenant_id_parent_id_os_calendar"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_calendar")),
        sa.UniqueConstraint("tenant_id", "external_id", name=op.f("uq_os_calendar_tenant_id_external_id")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_calendar_tenant_id_id")),
    )
    op.create_index("ix_os_calendar_parent", "os_calendar", ["tenant_id", "parent_id"], unique=False)

    op.create_table(
        "os_blocked_period",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("start_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("end_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("booking_type_ids", _json(), nullable=False),
        sa.Column("node_ids", _json(), nullable=False),
        sa.Column("on_violation", sa.String(length=16), nullable=False),
        *_main_columns(),
        sa.CheckConstraint("end_at > start_at", name=op.f("ck_os_blocked_period_time_range")),
        sa.CheckConstraint("on_violation IN ('reject', 'warn')", name=op.f("ck_os_blocked_period_on_violation")),
        sa.ForeignKeyConstraint(
            ["tenant_id", "workspace_id"],
            ["os_workspace.tenant_id", "os_workspace.id"],
            name=op.f("fk_os_blocked_period_tenant_id_workspace_id_os_workspace"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_blocked_period")),
        sa.UniqueConstraint("tenant_id", "external_id", name=op.f("uq_os_blocked_period_tenant_id_external_id")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_blocked_period_tenant_id_id")),
    )
    op.create_index("ix_os_blocked_period_end", "os_blocked_period", ["tenant_id", "end_at"], unique=False)
    op.create_index(
        "ix_os_blocked_period_workspace_start",
        "os_blocked_period",
        ["tenant_id", "workspace_id", "start_at"],
        unique=False,
    )

    # SQLite rebuilds a table to add a foreign key or a check (batch mode); `migrate()` turns its foreign keys off
    # while it runs, since other tables point at these.
    with op.batch_alter_table("os_workspace") as batch:
        batch.add_column(sa.Column("time_zone", sa.String(length=64), server_default="UTC", nullable=False))

    for table in ("os_resource_type", "os_resource"):
        with op.batch_alter_table(table) as batch:
            batch.add_column(sa.Column("calendar_id", sa.Uuid(), nullable=True))
            batch.create_foreign_key(
                op.f(f"fk_{table}_tenant_id_calendar_id_os_calendar"),
                "os_calendar",
                ["tenant_id", "calendar_id"],
                ["tenant_id", "id"],
            )
            batch.create_index(f"ix_{table}_calendar", ["tenant_id", "calendar_id"], unique=False)

    with op.batch_alter_table("os_booking_type") as batch:
        batch.add_column(sa.Column("granularity", sa.String(length=16), server_default="any", nullable=False))
        batch.add_column(sa.Column("minute_step", sa.Integer(), server_default=sa.text("1"), nullable=False))
        batch.add_column(sa.Column("rules", _json(), server_default="[]", nullable=False))
        batch.create_check_constraint(
            op.f("ck_os_booking_type_granularity"), "granularity IN ('any', 'minute', 'half_day', 'day')"
        )
        batch.create_check_constraint(op.f("ck_os_booking_type_minute_step"), "minute_step BETWEEN 1 AND 1440")


def downgrade() -> None:
    with op.batch_alter_table("os_booking_type") as batch:
        batch.drop_constraint(op.f("ck_os_booking_type_minute_step"), type_="check")
        batch.drop_constraint(op.f("ck_os_booking_type_granularity"), type_="check")
        batch.drop_column("rules")
        batch.drop_column("minute_step")
        batch.drop_column("granularity")

    for table in ("os_resource", "os_resource_type"):
        with op.batch_alter_table(table) as batch:
            batch.drop_index(f"ix_{table}_calendar")
            batch.drop_constraint(op.f(f"fk_{table}_tenant_id_calendar_id_os_calendar"), type_="foreignkey")
            batch.drop_column("calendar_id")

    with op.batch_alter_table("os_workspace") as batch:
        batch.drop_column("time_zone")

    op.drop_index("ix_os_blocked_period_workspace_start", table_name="os_blocked_period")
    op.drop_index("ix_os_blocked_period_end", table_name="os_blocked_period")
    op.drop_table("os_blocked_period")
    op.drop_index("ix_os_calendar_parent", table_name="os_calendar")
    op.drop_table("os_calendar")
