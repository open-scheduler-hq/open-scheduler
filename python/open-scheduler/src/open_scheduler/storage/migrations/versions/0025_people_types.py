"""Resource types whose rows are people (M3 spec §2.3): a resource type's `people` (false). Downgrading drops it.

Revision ID: 0025
Revises: 0024
Create Date: 2026-12-22 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0025"
down_revision: str | None = "0024"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("os_resource_type") as batch:
        batch.add_column(sa.Column("people", sa.Boolean(), server_default=sa.false(), nullable=False))


def downgrade() -> None:
    with op.batch_alter_table("os_resource_type") as batch:
        batch.drop_column("people")
