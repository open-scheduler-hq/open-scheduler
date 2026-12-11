"""The proposals an assistant makes over MCP (M9 spec §5.4; part D plan, decision 7).

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-11 22:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import open_scheduler.storage.types

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UTC = open_scheduler.storage.types.UTCDateTime
_JSON = open_scheduler.storage.types.JSONType


def upgrade() -> None:
    op.create_table(
        "osp_ai_proposal",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.String(length=255), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("draft", _JSON, nullable=False),
        sa.Column("check", _JSON, nullable=True),
        sa.Column("expires_at", _UTC(timezone=True), nullable=False),
        sa.Column("created_at", _UTC(timezone=True), nullable=False),
        sa.Column("updated_at", _UTC(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osp_ai_proposal")),
    )
    op.create_index(
        "ix_osp_ai_proposal_tenant_id_user_id_created_at", "osp_ai_proposal", ["tenant_id", "user_id", "created_at"]
    )


def downgrade() -> None:
    op.drop_index("ix_osp_ai_proposal_tenant_id_user_id_created_at", table_name="osp_ai_proposal")
    op.drop_table("osp_ai_proposal")
