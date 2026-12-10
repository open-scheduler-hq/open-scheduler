"""Files (M8 spec §6.1): the `os_file` table, a picture's type, size and hash per row; its bytes are in the host's
store. Downgrading drops the table (the stored bytes stay where they are).

Revision ID: 0017
Revises: 0016
Create Date: 2026-12-09 23:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import open_scheduler.storage.types

revision: str = "0017"
down_revision: str | None = "0016"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _time(name: str) -> sa.Column[object]:
    return sa.Column(name, open_scheduler.storage.types.UTCDateTime(), nullable=False)


def upgrade() -> None:
    op.create_table(
        "os_file",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("content_type", sa.String(length=32), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("width", sa.Integer(), nullable=False),
        sa.Column("height", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("created_by", sa.String(length=255), nullable=True),
        _time("created_at"),
        _time("updated_at"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_file")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_file_tenant_id_id")),
    )
    op.create_index("ix_os_file_created", "os_file", ["tenant_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_os_file_created", table_name="os_file")
    op.drop_table("os_file")
