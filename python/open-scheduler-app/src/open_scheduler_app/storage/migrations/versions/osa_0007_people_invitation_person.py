"""An invitation from People remembers its person (M10 spec §4.2).

Revision ID: osa_0007
Revises: osa_0006
Create Date: 2026-12-20 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "osa_0007"
down_revision: str | None = "osa_0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("osa_invitation") as batch:
        batch.add_column(sa.Column("person_id", sa.String(length=36), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("osa_invitation") as batch:
        batch.drop_column("person_id")
