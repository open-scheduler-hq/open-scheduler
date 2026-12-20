"""Invitations sent from People (M10 spec §4.2).

Revision ID: osa_0006
Revises: osa_0005
Create Date: 2026-12-20 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "osa_0006"
down_revision: str | None = "osa_0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("osa_invitation") as batch:
        batch.add_column(sa.Column("from_people", sa.Boolean(), server_default=sa.false(), nullable=False))


def downgrade() -> None:
    with op.batch_alter_table("osa_invitation") as batch:
        batch.drop_column("from_people")
