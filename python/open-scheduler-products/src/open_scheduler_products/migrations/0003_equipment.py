"""Equipment & rooms (M10 spec §6): categories, items that need a qualification, qualifications, reminders sent.

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-21 22:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import open_scheduler.storage.types

revision: str = "0003"
down_revision: str | None = "0002"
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
        "osp_products_equipment_category",
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("resource_type_id", sa.Uuid(), nullable=False),
        sa.Column("booking_type_id", sa.Uuid(), nullable=False),
        sa.Column("preset", sa.String(16), nullable=False),
        sa.Column("qualification_required", sa.Boolean(), nullable=False),
        unique=("tenant_id", "resource_type_id"),
        unique_name="uq_osp_products_equipment_category_type",
    )
    _table(
        "osp_products_equipment_item",
        sa.Column("resource_id", sa.Uuid(), nullable=False),
        unique=("tenant_id", "resource_id"),
        unique_name="uq_osp_products_equipment_item_resource",
    )
    _table(
        "osp_products_qualification",
        sa.Column("user_id", sa.String(255), nullable=False),
        sa.Column("target_kind", sa.String(16), nullable=False),
        sa.Column("target_id", sa.Uuid(), nullable=False),
        sa.Column("valid_until", sa.Date(), nullable=True),
        sa.Column("reminded_until", sa.Date(), nullable=True),
        unique=("tenant_id", "user_id", "target_kind", "target_id"),
        unique_name="uq_osp_products_qualification",
    )
    op.create_index("ix_osp_products_qualification_until", "osp_products_qualification", ["tenant_id", "valid_until"])
    _table(
        "osp_products_equipment_reminder",
        sa.Column("booking_id", sa.Uuid(), nullable=False),
        sa.Column("due_at", _UTC(timezone=True), nullable=False),
        unique=("tenant_id", "booking_id", "due_at"),
        unique_name="uq_osp_products_equipment_reminder_due",
    )


def downgrade() -> None:
    op.drop_table("osp_products_equipment_reminder")
    op.drop_index("ix_osp_products_qualification_until", table_name="osp_products_qualification")
    for name in ("osp_products_qualification", "osp_products_equipment_item", "osp_products_equipment_category"):
        op.drop_table(name)
