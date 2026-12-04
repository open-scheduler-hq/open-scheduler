"""The test plugin `notes`' first revision (M4 spec §6): notes on bookings, whose key to `os_booking` cascades, and
notes shared by link, a system table.

Revision ID: 0001
Revises:
Create Date: 2026-12-04 02:22:29.802641
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import open_scheduler.storage.types

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "osp_notes_share",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("token", sa.String(length=64), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osp_notes_share")),
        sa.UniqueConstraint("token", name=op.f("uq_osp_notes_share_token")),
    )
    op.create_table(
        "osp_notes_note",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("booking_id", sa.Uuid(), nullable=False),
        sa.Column("author", sa.String(length=255), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(timezone=True), nullable=False),
        sa.Column("updated_at", open_scheduler.storage.types.UTCDateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id", "booking_id"],
            ["os_booking.tenant_id", "os_booking.id"],
            name=op.f("fk_osp_notes_note_tenant_id_booking_id_os_booking"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osp_notes_note")),
    )
    op.create_index("ix_osp_notes_note_booking", "osp_notes_note", ["tenant_id", "booking_id"])


def downgrade() -> None:
    op.drop_index("ix_osp_notes_note_booking", table_name="osp_notes_note")
    op.drop_table("osp_notes_note")
    op.drop_table("osp_notes_share")
