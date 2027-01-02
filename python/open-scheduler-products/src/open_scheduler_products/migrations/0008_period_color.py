"""A marked period without a color of its own (M12 spec §4.4): the chart draws it in its own, lighter on a dark page.

Revision ID: 0008
Revises: 0007
Create Date: 2027-01-02 11:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PERIOD = sa.table("osp_products_gantt_period", sa.column("color", sa.String(7)))
_LIGHT = "#546e7a"  # the chart's own on a light page


def upgrade() -> None:
    with op.batch_alter_table(_PERIOD.name) as batch:
        batch.alter_column("color", existing_type=sa.String(7), nullable=True)


def downgrade() -> None:
    op.execute(_PERIOD.update().where(_PERIOD.c.color.is_(None)).values(color=_LIGHT))
    with op.batch_alter_table(_PERIOD.name) as batch:
        batch.alter_column("color", existing_type=sa.String(7), nullable=False)
