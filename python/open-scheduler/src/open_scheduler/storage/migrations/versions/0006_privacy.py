"""Privacy (M3 part B): private booking types, with the label shown in their place, and private fields.

Every booking type becomes public, with no label. Field definitions are JSON, so stored ones need nothing: one without
`private` isn't private. Downgrading drops the columns and takes `private` out of every stored field definition,
which part A's code doesn't know: after it, every type and field is public, also after upgrading again.

Revision ID: 0006
Revises: 0005
Create Date: 2026-12-03 09:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("os_booking_type") as batch:
        batch.add_column(sa.Column("privacy", sa.String(length=16), server_default="public", nullable=False))
        batch.add_column(sa.Column("private_label", sa.String(length=200), server_default="", nullable=False))
        batch.create_check_constraint(op.f("ck_os_booking_type_privacy"), "privacy IN ('public', 'private')")


def downgrade() -> None:
    for table_name in ("os_booking_type", "os_resource_type"):
        _forget_private_fields(table_name)
    with op.batch_alter_table("os_booking_type") as batch:
        batch.drop_constraint(op.f("ck_os_booking_type_privacy"), type_="check")
        batch.drop_column("private_label")
        batch.drop_column("privacy")


def _forget_private_fields(table_name: str) -> None:
    """Takes `private` out of the table's stored field definitions, in every tenant."""
    table = sa.table(
        table_name,
        sa.column("id", sa.Uuid()),
        sa.column("field_defs", sa.JSON().with_variant(postgresql.JSONB(), "postgresql")),
    )
    connection = op.get_bind()
    for id, defs in connection.execute(sa.select(table.c.id, table.c.field_defs)).all():
        if any("private" in definition for definition in defs or ()):
            kept = [{key: value for key, value in d.items() if key != "private"} for d in defs]
            connection.execute(table.update().where(table.c.id == id).values(field_defs=kept))
