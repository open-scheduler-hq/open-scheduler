"""Staffing (M8 spec §7): a booking type's `tentative` and `archived` (false) and `category` (null); a booking's and a
series' `tentative` (false). Downgrading drops them.

Revision ID: 0018
Revises: 0017
Create Date: 2026-12-10 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0018"
down_revision: str | None = "0017"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _flag(name: str) -> sa.Column[bool]:
    return sa.Column(name, sa.Boolean(), server_default=sa.false(), nullable=False)


def upgrade() -> None:
    with op.batch_alter_table("os_booking_type") as batch:
        batch.add_column(_flag("tentative"))
        batch.add_column(sa.Column("category", sa.String(length=100), nullable=True))
        batch.add_column(_flag("archived"))
    with op.batch_alter_table("os_booking_series") as batch:
        batch.add_column(_flag("tentative"))
    with op.batch_alter_table("os_booking") as batch:
        batch.add_column(_flag("tentative"))


def downgrade() -> None:
    with op.batch_alter_table("os_booking") as batch:
        batch.drop_column("tentative")
    with op.batch_alter_table("os_booking_series") as batch:
        batch.drop_column("tentative")
    with op.batch_alter_table("os_booking_type") as batch:
        for name in ("archived", "category", "tentative"):
            batch.drop_column(name)
