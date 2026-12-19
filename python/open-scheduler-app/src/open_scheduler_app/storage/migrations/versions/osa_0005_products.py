"""The products an organization added (M10 spec §2.3).

Revision ID: osa_0005
Revises: osa_0004
Create Date: 2026-12-19 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import open_scheduler.storage.types

revision: str = "osa_0005"
down_revision: str | None = "osa_0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "osa_product",
        sa.Column("organization_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.String(length=64), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.ForeignKeyConstraint(
            ["organization_id"],
            ["osa_organization.id"],
            name=op.f("fk_osa_product_organization_id_osa_organization"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["osa_user.id"], name=op.f("fk_osa_product_created_by_osa_user"), ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("organization_id", "product_id", name=op.f("pk_osa_product")),
    )


def downgrade() -> None:
    op.drop_table("osa_product")
