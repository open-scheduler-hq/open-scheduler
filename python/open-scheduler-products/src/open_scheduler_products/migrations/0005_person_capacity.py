"""A person's hours a day where Planning is active (M10 spec §7.2): the capacity the plugin last set, their working
day, so one an admin set otherwise is kept.

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-22 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import open_scheduler.storage.types

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UTC = open_scheduler.storage.types.UTCDateTime


def upgrade() -> None:
    op.create_table(
        "osp_products_person_capacity",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("person_id", sa.Uuid(), nullable=False),
        sa.Column("hours", open_scheduler.storage.types.DecimalType(), nullable=False),
        sa.Column("created_at", _UTC(timezone=True), nullable=False),
        sa.Column("updated_at", _UTC(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osp_products_person_capacity")),
        sa.UniqueConstraint("tenant_id", "person_id", name="uq_osp_products_person_capacity_person"),
    )


def downgrade() -> None:
    op.drop_table("osp_products_person_capacity")
