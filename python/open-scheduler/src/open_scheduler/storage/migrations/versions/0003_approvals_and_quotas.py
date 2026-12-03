"""Approvals and quotas: booking statuses and their history, approval on booking types, quotas (M2 part B).

Every existing booking becomes `confirmed`, with one history entry by its creator at its creation time. Downgrading
keeps every booking, declined and cancelled ones included, as an ordinary booking again.

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-02 23:00:00.000000
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import open_scheduler.storage.types
from open_scheduler.ids import uuid7

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

STATUSES = "status IN ('requested', 'confirmed', 'declined', 'cancelled')"
BATCH = 1000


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
    # SQLite rebuilds a table to add a check (batch mode); `migrate()` turns its foreign keys off while it runs.
    with op.batch_alter_table("os_booking_type") as batch:
        batch.add_column(sa.Column("approval", sa.String(length=16), server_default="none", nullable=False))
        batch.create_check_constraint(op.f("ck_os_booking_type_approval"), "approval IN ('none', 'required')")

    with op.batch_alter_table("os_booking") as batch:
        batch.add_column(sa.Column("status", sa.String(length=16), server_default="confirmed", nullable=False))
        batch.create_check_constraint(op.f("ck_os_booking_status"), STATUSES)
        batch.create_index("ix_os_booking_status", ["tenant_id", "workspace_id", "status"], unique=False)

    first, last = _record_columns()
    op.create_table(
        "os_booking_status_change",
        *first,
        sa.Column("booking_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("comment", sa.String(length=2000), nullable=True),
        sa.Column("user_id", sa.String(length=255), nullable=True),
        *last,
        sa.CheckConstraint(STATUSES, name=op.f("ck_os_booking_status_change_status")),
        _tenant_fk("os_booking_status_change", "booking_id", "os_booking"),
        *_keys("os_booking_status_change"),
    )
    op.create_index(
        "ix_os_booking_status_change_booking", "os_booking_status_change", ["tenant_id", "booking_id"], unique=False
    )

    first, last = _record_columns()
    op.create_table(
        "os_quota",
        *first,
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("booking_type_ids", _json(), nullable=False),
        sa.Column("unit", sa.String(length=16), nullable=False),
        sa.Column("per", sa.String(length=16), nullable=False),
        sa.Column("period", sa.String(length=16), nullable=False),
        sa.Column("year_start_month", sa.Integer(), nullable=False),
        sa.Column("allowance", open_scheduler.storage.types.DecimalType(), nullable=True),
        sa.Column("on_exceed", sa.String(length=16), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("metadata", _json(), nullable=False),
        sa.Column("external_id", sa.String(length=255), nullable=True),
        *last,
        sa.CheckConstraint("unit IN ('days', 'hours', 'working_hours', 'bookings')", name=op.f("ck_os_quota_unit")),
        sa.CheckConstraint("per IN ('resource', 'user', 'workspace')", name=op.f("ck_os_quota_per")),
        sa.CheckConstraint(
            "period IN ('year', 'quarter', 'month', 'week', 'day', 'none')", name=op.f("ck_os_quota_period")
        ),
        sa.CheckConstraint("year_start_month BETWEEN 1 AND 12", name=op.f("ck_os_quota_year_start_month")),
        sa.CheckConstraint("on_exceed IN ('reject', 'warn')", name=op.f("ck_os_quota_on_exceed")),
        _tenant_fk("os_quota", "workspace_id", "os_workspace"),
        *_keys("os_quota"),
        sa.UniqueConstraint("tenant_id", "external_id", name=op.f("uq_os_quota_tenant_id_external_id")),
    )
    op.create_index("ix_os_quota_workspace", "os_quota", ["tenant_id", "workspace_id"], unique=False)

    first, last = _record_columns()
    op.create_table(
        "os_quota_allowance",
        *first,
        sa.Column("quota_id", sa.Uuid(), nullable=False),
        sa.Column("subject", sa.String(length=255), nullable=False),
        sa.Column("amount", open_scheduler.storage.types.DecimalType(), nullable=False),
        sa.Column("valid_from", sa.Date(), nullable=False),
        *last,
        _tenant_fk("os_quota_allowance", "quota_id", "os_quota"),
        *_keys("os_quota_allowance"),
        sa.UniqueConstraint(
            "tenant_id",
            "quota_id",
            "subject",
            "valid_from",
            name=op.f("uq_os_quota_allowance_tenant_id_quota_id_subject_valid_from"),
        ),
    )

    first, last = _record_columns()
    op.create_table(
        "os_quota_grant",
        *first,
        sa.Column("quota_id", sa.Uuid(), nullable=False),
        sa.Column("subject", sa.String(length=255), nullable=False),
        sa.Column("amount", open_scheduler.storage.types.DecimalType(), nullable=False),
        sa.Column("valid_from", sa.Date(), nullable=False),
        sa.Column("valid_until", sa.Date(), nullable=True),
        sa.Column("note", sa.String(length=2000), nullable=True),
        sa.Column("metadata", _json(), nullable=False),
        sa.Column("external_id", sa.String(length=255), nullable=True),
        *last,
        sa.CheckConstraint(
            "valid_until IS NULL OR valid_until >= valid_from", name=op.f("ck_os_quota_grant_valid_range")
        ),
        _tenant_fk("os_quota_grant", "quota_id", "os_quota"),
        *_keys("os_quota_grant"),
        sa.UniqueConstraint("tenant_id", "external_id", name=op.f("uq_os_quota_grant_tenant_id_external_id")),
    )
    op.create_index("ix_os_quota_grant_subject", "os_quota_grant", ["tenant_id", "quota_id", "subject"], unique=False)

    first, last = _record_columns()
    op.create_table(
        "os_quota_usage",
        *first,
        sa.Column("quota_id", sa.Uuid(), nullable=False),
        sa.Column("subject", sa.String(length=255), nullable=False),
        sa.Column("booking_id", sa.Uuid(), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("amount", open_scheduler.storage.types.DecimalType(), nullable=False),
        *last,
        _tenant_fk("os_quota_usage", "quota_id", "os_quota"),
        _tenant_fk("os_quota_usage", "booking_id", "os_booking"),
        *_keys("os_quota_usage"),
    )
    op.create_index(
        "ix_os_quota_usage_subject_date", "os_quota_usage", ["tenant_id", "quota_id", "subject", "date"], unique=False
    )
    op.create_index("ix_os_quota_usage_booking", "os_quota_usage", ["tenant_id", "booking_id"], unique=False)

    _backfill_history()


def _backfill_history() -> None:
    """One `confirmed` entry per existing booking, by its creator at its creation time."""
    utc = open_scheduler.storage.types.UTCDateTime()
    bookings = sa.table(
        "os_booking",
        sa.column("id", sa.Uuid()),
        sa.column("tenant_id", sa.String()),
        sa.column("created_by", sa.String()),
        sa.column("created_at", utc),
    )
    changes = sa.table(
        "os_booking_status_change",
        sa.column("id", sa.Uuid()),
        sa.column("tenant_id", sa.String()),
        sa.column("booking_id", sa.Uuid()),
        sa.column("status", sa.String()),
        sa.column("comment", sa.String()),
        sa.column("user_id", sa.String()),
        sa.column("created_at", utc),
        sa.column("updated_at", utc),
    )
    query = sa.select(bookings.c.id, bookings.c.tenant_id, bookings.c.created_by, bookings.c.created_at)
    rows = op.get_bind().execute(query.order_by(bookings.c.id)).all()
    for start in range(0, len(rows), BATCH):
        op.bulk_insert(
            changes,
            [
                {
                    "id": uuid7(),
                    "tenant_id": row.tenant_id,
                    "booking_id": row.id,
                    "status": "confirmed",
                    "comment": None,
                    "user_id": row.created_by,
                    "created_at": row.created_at,
                    "updated_at": row.created_at,
                }
                for row in rows[start : start + BATCH]
            ],
        )


def downgrade() -> None:
    op.drop_index("ix_os_quota_usage_booking", table_name="os_quota_usage")
    op.drop_index("ix_os_quota_usage_subject_date", table_name="os_quota_usage")
    op.drop_table("os_quota_usage")
    op.drop_index("ix_os_quota_grant_subject", table_name="os_quota_grant")
    op.drop_table("os_quota_grant")
    op.drop_table("os_quota_allowance")
    op.drop_index("ix_os_quota_workspace", table_name="os_quota")
    op.drop_table("os_quota")
    op.drop_index("ix_os_booking_status_change_booking", table_name="os_booking_status_change")
    op.drop_table("os_booking_status_change")

    with op.batch_alter_table("os_booking") as batch:
        batch.drop_index("ix_os_booking_status")
        batch.drop_constraint(op.f("ck_os_booking_status"), type_="check")
        batch.drop_column("status")

    with op.batch_alter_table("os_booking_type") as batch:
        batch.drop_constraint(op.f("ck_os_booking_type_approval"), type_="check")
        batch.drop_column("approval")
