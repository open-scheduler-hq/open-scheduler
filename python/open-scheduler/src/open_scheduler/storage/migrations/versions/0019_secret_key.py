"""The secret key's fingerprint (M9 spec §2.5): `os_secret_key`, one row (id 1) with no fingerprint, which the first
start with a key fills. Downgrading drops it.

Revision ID: 0019
Revises: 0018
Create Date: 2026-12-10 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from open_scheduler.storage.types import UTCDateTime

revision: str = "0019"
down_revision: str | None = "0018"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    table = op.create_table(
        "os_secret_key",
        sa.Column("id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("fingerprint", sa.String(length=32), nullable=True),
        sa.Column("set_at", UTCDateTime(), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_secret_key")),
    )
    op.bulk_insert(table, [{"id": 1, "fingerprint": None, "set_at": None}])


def downgrade() -> None:
    op.drop_table("os_secret_key")
