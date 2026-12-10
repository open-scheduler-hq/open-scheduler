"""The AI plugin's first revision (M9 spec §2; part A plan decisions 6 and 7): the instance's and the organizations'
settings, and the throttle's and the use's counters.

Revision ID: 0001
Revises:
Create Date: 2026-12-10 19:00:00.000000
"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import open_scheduler.storage.types

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UTC = open_scheduler.storage.types.UTCDateTime
_JSON = open_scheduler.storage.types.JSONType


def upgrade() -> None:
    op.create_table(
        "osp_ai_instance",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("provider", sa.String(length=32), nullable=True),
        sa.Column("model", sa.String(length=200), nullable=True),
        sa.Column("base_url", sa.String(length=500), nullable=True),
        sa.Column("key_sealed", sa.Text(), nullable=True),
        sa.Column("allowed_base_urls", _JSON, nullable=True),
        sa.Column("features", _JSON, nullable=True),
        sa.Column("share", sa.String(length=8), nullable=True),
        sa.Column("ceiling", sa.BigInteger(), nullable=True),
        sa.Column("throttle_booking", sa.Integer(), nullable=True),
        sa.Column("throttle_setup", sa.Integer(), nullable=True),
        sa.Column("fallback", sa.Boolean(), nullable=False),
        sa.Column("updated_at", _UTC(timezone=True), nullable=True),
        sa.Column("updated_by", sa.String(length=255), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osp_ai_instance")),
    )
    instance = sa.table("osp_ai_instance", sa.column("id", sa.Uuid()), sa.column("fallback", sa.Boolean()))
    op.bulk_insert(instance, [{"id": uuid.UUID(int=0), "fallback": False}])  # the one row; nothing set yet
    op.create_table(
        "osp_ai_setting",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("mode", sa.String(length=8), nullable=True),
        sa.Column("provider", sa.String(length=32), nullable=True),
        sa.Column("model", sa.String(length=200), nullable=True),
        sa.Column("base_url", sa.String(length=500), nullable=True),
        sa.Column("key_sealed", sa.Text(), nullable=True),
        sa.Column("setup_on", sa.Boolean(), nullable=False),
        sa.Column("booking_on", sa.Boolean(), nullable=False),
        sa.Column("private_types", sa.Boolean(), nullable=False),
        sa.Column("mcp", sa.Boolean(), nullable=False),
        sa.Column("ceiling", sa.BigInteger(), nullable=True),
        sa.Column("updated_by", sa.String(length=255), nullable=True),
        sa.Column("created_at", _UTC(timezone=True), nullable=False),
        sa.Column("updated_at", _UTC(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osp_ai_setting")),
        sa.UniqueConstraint("tenant_id", name="uq_osp_ai_setting_tenant_id"),
    )
    op.create_table(
        "osp_ai_throttle",
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.String(length=255), nullable=False),
        sa.Column("feature", sa.String(length=16), nullable=False),
        sa.Column("window_start", _UTC(timezone=True), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("tenant_id", "user_id", "feature", "window_start", name=op.f("pk_osp_ai_throttle")),
    )
    op.create_table(
        "osp_ai_usage",
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("feature", sa.String(length=16), nullable=False),
        sa.Column("requests", sa.BigInteger(), nullable=False),
        sa.Column("input_tokens", sa.BigInteger(), nullable=False),
        sa.Column("output_tokens", sa.BigInteger(), nullable=False),
        sa.Column("errors", sa.BigInteger(), nullable=False),
        sa.PrimaryKeyConstraint("tenant_id", "day", "feature", name=op.f("pk_osp_ai_usage")),
    )


def downgrade() -> None:
    op.drop_table("osp_ai_usage")
    op.drop_table("osp_ai_throttle")
    op.drop_table("osp_ai_setting")
    op.drop_table("osp_ai_instance")
