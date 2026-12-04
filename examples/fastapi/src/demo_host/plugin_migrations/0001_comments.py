"""The demo plugin's first revision: comments on bookings. The key to `os_booking` holds the tenant, as the core's
keys do, and cascades, so the database deletes a booking's comments with it. The handler's comments keep the event
they're about, once each.

The library supplies the Alembic environment; the history is the plugin's own, in `osp_demo_alembic_version`.
Generated with Alembic's autogenerate against the plugin's model, then tidied.

Revision ID: 0001
Revises:
Create Date: 2026-12-04 04:10:24.152886
"""

from collections.abc import Sequence

import open_scheduler.storage.types
import sqlalchemy as sa
from alembic import op

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "osp_demo_comment",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("booking_id", sa.Uuid(), nullable=False),
        sa.Column("author", sa.String(length=255), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=True),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(timezone=True), nullable=False),
        sa.Column("updated_at", open_scheduler.storage.types.UTCDateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id", "booking_id"],
            ["os_booking.tenant_id", "os_booking.id"],
            name=op.f("fk_osp_demo_comment_tenant_id_booking_id_os_booking"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osp_demo_comment")),
        sa.UniqueConstraint("tenant_id", "event_id", name=op.f("uq_osp_demo_comment_tenant_id_event_id")),
    )
    op.create_index("ix_osp_demo_comment_booking", "osp_demo_comment", ["tenant_id", "booking_id"])


def downgrade() -> None:
    op.drop_index("ix_osp_demo_comment_booking", table_name="osp_demo_comment")
    op.drop_table("osp_demo_comment")
