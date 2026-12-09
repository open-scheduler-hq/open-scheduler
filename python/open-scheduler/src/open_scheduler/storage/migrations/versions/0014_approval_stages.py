"""Approval in stages and substitutes (M8 spec §3): a booking type's `approval_stages` (empty), a booking's
`approval_stage` (`approval`, the implicit stage's key, for every request; None otherwise), the history's `stage` and
`on_behalf_of` (None), and `os_approval_substitute`, empty. Downgrading drops them.

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-09 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import open_scheduler.storage.types

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def _time(name: str) -> sa.Column[object]:
    return sa.Column(name, open_scheduler.storage.types.UTCDateTime(), nullable=False)


def upgrade() -> None:
    with op.batch_alter_table("os_booking_type") as batch:
        batch.add_column(sa.Column("approval_stages", _json(), server_default="[]", nullable=False))
    with op.batch_alter_table("os_booking") as batch:
        batch.add_column(sa.Column("approval_stage", sa.String(length=64), nullable=True))
    op.execute("UPDATE os_booking SET approval_stage = 'approval' WHERE status = 'requested'")
    with op.batch_alter_table("os_booking_status_change") as batch:
        batch.add_column(sa.Column("stage", sa.String(length=64), nullable=True))
        batch.add_column(sa.Column("on_behalf_of", sa.String(length=255), nullable=True))
    op.create_table(
        "os_approval_substitute",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.String(length=255), nullable=False),
        sa.Column("substitute_id", sa.String(length=255), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=True),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("end_date", sa.Date(), nullable=False),
        sa.Column("note", sa.String(length=500), nullable=True),
        sa.Column("created_by", sa.String(length=255), nullable=True),
        _time("created_at"),
        _time("updated_at"),
        sa.CheckConstraint("end_date >= start_date", name=op.f("ck_os_approval_substitute_date_range")),
        sa.ForeignKeyConstraint(
            ["tenant_id", "workspace_id"],
            ["os_workspace.tenant_id", "os_workspace.id"],
            name=op.f("fk_os_approval_substitute_tenant_id_workspace_id_os_workspace"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_approval_substitute")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_approval_substitute_tenant_id_id")),
    )
    op.create_index(
        "ix_os_approval_substitute_substitute", "os_approval_substitute", ["tenant_id", "substitute_id", "end_date"]
    )
    op.create_index("ix_os_approval_substitute_user", "os_approval_substitute", ["tenant_id", "user_id", "end_date"])


def downgrade() -> None:
    op.drop_index("ix_os_approval_substitute_user", table_name="os_approval_substitute")
    op.drop_index("ix_os_approval_substitute_substitute", table_name="os_approval_substitute")
    op.drop_table("os_approval_substitute")
    with op.batch_alter_table("os_booking_status_change") as batch:
        batch.drop_column("on_behalf_of")
        batch.drop_column("stage")
    with op.batch_alter_table("os_booking") as batch:
        batch.drop_column("approval_stage")
    with op.batch_alter_table("os_booking_type") as batch:
        batch.drop_column("approval_stages")
