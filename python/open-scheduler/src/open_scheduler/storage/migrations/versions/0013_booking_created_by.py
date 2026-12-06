"""The caller's own bookings across workspaces (M7 spec §3.4): the index `ix_os_booking_created_by` on
`(tenant_id, created_by)`, as `ix_os_booking_booked_for` serves `booked_for`. Downgrading drops it.

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-06 22:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index("ix_os_booking_created_by", "os_booking", ["tenant_id", "created_by"])


def downgrade() -> None:
    op.drop_index("ix_os_booking_created_by", table_name="os_booking")
