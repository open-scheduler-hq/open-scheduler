"""Plugins widen decisions and act in a user's write (M10 spec §3.2, §3.3), and booking types have kinds and
prototypes (§3.6): an event's `via` (the plugin a write was made through, null for none); a booking type's `kind`
(`""` for none) and `prototype`, at most one prototype of a kind per workspace, and only of a kind; a quota's
`prototype`. Downgrading drops them.

Revision ID: 0022
Revises: 0021
Create Date: 2026-12-18 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0022"
down_revision: str | None = "0021"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PROTOTYPE = "prototype"  # the partial index's condition, on both databases


def upgrade() -> None:
    with op.batch_alter_table("os_event") as batch:
        batch.add_column(sa.Column("via", sa.String(32), nullable=True))
    with op.batch_alter_table("os_booking_type") as batch:
        batch.add_column(sa.Column("kind", sa.String(40), server_default="", nullable=False))
        batch.add_column(sa.Column("prototype", sa.Boolean(), server_default=sa.false(), nullable=False))
    with op.batch_alter_table("os_booking_type") as batch:
        batch.create_check_constraint(op.f("ck_os_booking_type_prototype_kind"), "NOT prototype OR kind <> ''")
    op.create_index(
        "uq_os_booking_type_prototype",
        "os_booking_type",
        ["tenant_id", "workspace_id", "kind"],
        unique=True,
        sqlite_where=sa.text(_PROTOTYPE),
        postgresql_where=sa.text(_PROTOTYPE),
    )
    with op.batch_alter_table("os_quota") as batch:
        batch.add_column(sa.Column("prototype", sa.Boolean(), server_default=sa.false(), nullable=False))


def downgrade() -> None:
    with op.batch_alter_table("os_quota") as batch:
        batch.drop_column("prototype")
    op.drop_index("uq_os_booking_type_prototype", table_name="os_booking_type")
    with op.batch_alter_table("os_booking_type") as batch:
        batch.drop_constraint(op.f("ck_os_booking_type_prototype_kind"), type_="check")
        batch.drop_column("prototype")
        batch.drop_column("kind")
    with op.batch_alter_table("os_event") as batch:
        batch.drop_column("via")
