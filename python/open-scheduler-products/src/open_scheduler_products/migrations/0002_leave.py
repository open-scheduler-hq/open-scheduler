"""Leave (M10 spec §5): default allowances per location, the allowances the plugin wrote, and the reminders sent.

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-20 23:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import open_scheduler.storage.types

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UTC = open_scheduler.storage.types.UTCDateTime


def _table(name: str, *columns: sa.Column[object], unique: tuple[str, ...], unique_name: str) -> None:
    op.create_table(
        name,
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        *columns,
        sa.Column("created_at", _UTC(timezone=True), nullable=False),
        sa.Column("updated_at", _UTC(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{name}")),
        sa.UniqueConstraint(*unique, name=unique_name),
    )


def upgrade() -> None:
    _table(
        "osp_products_leave_default",
        sa.Column("quota_id", sa.Uuid(), nullable=False),
        sa.Column("location_id", sa.Uuid(), nullable=False),
        sa.Column("amount", sa.Numeric(12, 4), nullable=False),
        unique=("tenant_id", "quota_id", "location_id"),
        unique_name="uq_osp_products_leave_default_location",
    )
    _table(
        "osp_products_leave_allowance",
        sa.Column("quota_id", sa.Uuid(), nullable=False),
        sa.Column("resource_id", sa.Uuid(), nullable=False),
        sa.Column("allowance_id", sa.Uuid(), nullable=False),
        sa.Column("source", sa.String(16), nullable=False),
        unique=("tenant_id", "allowance_id"),
        unique_name="uq_osp_products_leave_allowance_row",
    )
    op.create_index(
        "ix_osp_products_leave_allowance_person",
        "osp_products_leave_allowance",
        ["tenant_id", "resource_id", "quota_id"],
    )
    _table(
        "osp_products_leave_reminder",
        sa.Column("booking_id", sa.Uuid(), nullable=False),
        sa.Column("stage", sa.String(64), nullable=False),
        sa.Column("reminded_at", _UTC(timezone=True), nullable=False),
        unique=("tenant_id", "booking_id", "stage"),
        unique_name="uq_osp_products_leave_reminder_stage",
    )


def downgrade() -> None:
    op.drop_index("ix_osp_products_leave_allowance_person", table_name="osp_products_leave_allowance")
    for name in ("osp_products_leave_reminder", "osp_products_leave_allowance", "osp_products_leave_default"):
        op.drop_table(name)
