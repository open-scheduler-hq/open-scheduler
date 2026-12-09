"""Handover and views (M8 spec §5): a booking type's `handover` (`none`); a booking's `checked_out_at`,
`checked_out_by`, `returned_at`, `returned_by` and `overdue_at` (null), with a partial index on the loans that are
out; a history entry's `handover` (null); a workspace's `views` (`{}`). Downgrading drops them.

Revision ID: 0016
Revises: 0015
Create Date: 2026-12-09 22:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import open_scheduler.storage.types

revision: str = "0016"
down_revision: str | None = "0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OUT = "checked_out_at IS NOT NULL AND returned_at IS NULL"


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def _time(name: str) -> sa.Column[object]:
    return sa.Column(name, open_scheduler.storage.types.UTCDateTime(), nullable=True)


def upgrade() -> None:
    with op.batch_alter_table("os_workspace") as batch:
        batch.add_column(sa.Column("views", _json(), server_default="{}", nullable=False))
    with op.batch_alter_table("os_booking_type") as batch:
        batch.add_column(sa.Column("handover", sa.String(length=16), server_default="none", nullable=False))
        batch.create_check_constraint(op.f("ck_os_booking_type_handover"), "handover IN ('none', 'staff', 'self')")
    with op.batch_alter_table("os_booking") as batch:
        batch.add_column(_time("checked_out_at"))
        batch.add_column(sa.Column("checked_out_by", sa.String(length=255), nullable=True))
        batch.add_column(_time("returned_at"))
        batch.add_column(sa.Column("returned_by", sa.String(length=255), nullable=True))
        batch.add_column(_time("overdue_at"))
    op.create_index(
        "ix_os_booking_out",
        "os_booking",
        ["tenant_id", "end_at"],
        sqlite_where=sa.text(_OUT),
        postgresql_where=sa.text(_OUT),
    )
    with op.batch_alter_table("os_booking_status_change") as batch:
        batch.add_column(sa.Column("handover", sa.String(length=16), nullable=True))
        batch.create_check_constraint(
            op.f("ck_os_booking_status_change_handover"), "handover IS NULL OR handover IN ('check_out', 'return')"
        )


def downgrade() -> None:
    with op.batch_alter_table("os_booking_status_change") as batch:
        batch.drop_constraint(op.f("ck_os_booking_status_change_handover"), type_="check")
        batch.drop_column("handover")
    op.drop_index("ix_os_booking_out", table_name="os_booking")
    with op.batch_alter_table("os_booking") as batch:
        for name in ("overdue_at", "returned_by", "returned_at", "checked_out_by", "checked_out_at"):
            batch.drop_column(name)
    with op.batch_alter_table("os_booking_type") as batch:
        batch.drop_constraint(op.f("ck_os_booking_type_handover"), type_="check")
        batch.drop_column("handover")
    with op.batch_alter_table("os_workspace") as batch:
        batch.drop_column("views")
