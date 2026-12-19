"""Resources active until a date (M10 spec §3.15), and booking types limited to resource types (§3.6): a resource's
`active_until` (null: no end) and a booking type's `resource_type_ids` (a JSON list of ids, `[]` for any).
Downgrading drops them.

Revision ID: 0023
Revises: 0022
Create Date: 2026-12-19 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0023"
down_revision: str | None = "0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    with op.batch_alter_table("os_resource") as batch:
        batch.add_column(sa.Column("active_until", sa.Date(), nullable=True))
    with op.batch_alter_table("os_booking_type") as batch:
        batch.add_column(sa.Column("resource_type_ids", _json(), server_default="[]", nullable=False))


def downgrade() -> None:
    with op.batch_alter_table("os_booking_type") as batch:
        batch.drop_column("resource_type_ids")
    with op.batch_alter_table("os_resource") as batch:
        batch.drop_column("active_until")
