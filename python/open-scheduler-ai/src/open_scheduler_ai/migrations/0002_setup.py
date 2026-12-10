"""The AI workspace setups (M9 spec §3, §2.8; part B plan, Task 4).

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-10 23:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import open_scheduler.storage.types

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UTC = open_scheduler.storage.types.UTCDateTime
_JSON = open_scheduler.storage.types.JSONType


def upgrade() -> None:
    op.create_table(
        "osp_ai_setup",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.String(length=255), nullable=False),
        sa.Column("groups", _JSON, nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("locale", sa.String(length=35), nullable=False),
        sa.Column("samples", sa.Boolean(), nullable=False),
        sa.Column("state", sa.String(length=16), nullable=False),
        sa.Column("turn", sa.Integer(), nullable=False),
        sa.Column("history", _JSON, nullable=False),
        sa.Column("template", _JSON, nullable=True),
        sa.Column("summary", sa.Text(), nullable=True),
        sa.Column("warnings", _JSON, nullable=True),
        sa.Column("errors", _JSON, nullable=True),
        sa.Column("input_tokens", sa.BigInteger(), nullable=False),
        sa.Column("output_tokens", sa.BigInteger(), nullable=False),
        sa.Column("finished_at", _UTC(timezone=True), nullable=True),
        sa.Column("created_at", _UTC(timezone=True), nullable=False),
        sa.Column("updated_at", _UTC(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osp_ai_setup")),
    )
    op.create_index("ix_osp_ai_setup_tenant_id_created_at", "osp_ai_setup", ["tenant_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_osp_ai_setup_tenant_id_created_at", table_name="osp_ai_setup")
    op.drop_table("osp_ai_setup")
