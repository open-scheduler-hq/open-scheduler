"""A workspace's product (M10 spec §2.2): `product`, the product whose workspace it is (null: none), unique per tenant
when set. Downgrading drops it.

Revision ID: 0024
Revises: 0023
Create Date: 2026-12-19 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0024"
down_revision: str | None = "0023"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("os_workspace") as batch:
        batch.add_column(sa.Column("product", sa.String(64), nullable=True))
        batch.create_unique_constraint("uq_os_workspace_tenant_id_product", ["tenant_id", "product"])


def downgrade() -> None:
    with op.batch_alter_table("os_workspace") as batch:
        batch.drop_constraint("uq_os_workspace_tenant_id_product", type_="unique")
        batch.drop_column("product")
