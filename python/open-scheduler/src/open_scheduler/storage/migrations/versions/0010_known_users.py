"""Users seen (M6 part A): the system table `os_known_user`, the users that tokens showed, one row per tenant and user,
so a service-mode engine can name people and read calendar feeds as their owner. Like the jobs, it has a `tenant_id`
but no tenant keys: `KnownUsers` writes it outside any tenant. It starts empty. Downgrading drops it.

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-05 20:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import open_scheduler.storage.types

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def _time(name: str) -> sa.Column[object]:
    return sa.Column(name, open_scheduler.storage.types.UTCDateTime(), nullable=False)


def upgrade() -> None:
    op.create_table(
        "os_known_user",
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.String(length=255), nullable=False),
        sa.Column("display_name", sa.String(length=255), nullable=False),
        sa.Column("groups", _json(), nullable=False),
        _time("issued_at"),
        _time("seen_at"),
        sa.PrimaryKeyConstraint("tenant_id", "user_id", name=op.f("pk_os_known_user")),
    )
    op.create_index("ix_os_known_user_seen_at", "os_known_user", ["seen_at"])


def downgrade() -> None:
    op.drop_index("ix_os_known_user_seen_at", table_name="os_known_user")
    op.drop_table("os_known_user")
