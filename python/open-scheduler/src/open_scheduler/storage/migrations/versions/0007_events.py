"""Events (M3 part C): the event log, and each tenant's counter of it.

Both start empty: the writes before this revision have no events. Downgrading drops both tables.

Revision ID: 0007
Revises: 0006
Create Date: 2026-12-03 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import open_scheduler.storage.types

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.create_table(
        "os_event",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("seq", sa.BigInteger(), nullable=False),
        sa.Column("type", sa.String(length=64), nullable=False),
        sa.Column("occurred_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("actor", sa.String(length=255), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=True),
        sa.Column("subject_kind", sa.String(length=32), nullable=False),
        sa.Column("subject_id", sa.Uuid(), nullable=False),
        sa.Column("data", _json(), nullable=False),
        sa.Column("changes", _json(), nullable=True),
        sa.Column("comment", sa.Text(), nullable=True),
        sa.Column("overridden", _json(), nullable=False),
        sa.Column("facts", _json(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_event")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_event_tenant_id_id")),
        sa.UniqueConstraint("tenant_id", "seq", name=op.f("uq_os_event_tenant_id_seq")),
    )
    op.create_index("ix_os_event_occurred_at", "os_event", ["tenant_id", "occurred_at"])
    op.create_table(
        "os_event_counter",
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("last_seq", sa.BigInteger(), nullable=False),
        sa.Column("pruned_through", sa.BigInteger(), nullable=False),
        sa.PrimaryKeyConstraint("tenant_id", name=op.f("pk_os_event_counter")),
    )


def downgrade() -> None:
    op.drop_table("os_event_counter")
    op.drop_index("ix_os_event_occurred_at", table_name="os_event")
    op.drop_table("os_event")
