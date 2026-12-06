"""Writes on events (M7 spec §2.1): `os_event.write_id`, the same for every event of one write, indexed per tenant so a
write's events are read together. Events from before it have none. Downgrading drops the column.

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-06 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("os_event") as batch:
        batch.add_column(sa.Column("write_id", sa.Uuid(), nullable=True))
    op.create_index("ix_os_event_write_id", "os_event", ["tenant_id", "write_id"])


def downgrade() -> None:
    op.drop_index("ix_os_event_write_id", table_name="os_event")
    with op.batch_alter_table("os_event") as batch:
        batch.drop_column("write_id")
