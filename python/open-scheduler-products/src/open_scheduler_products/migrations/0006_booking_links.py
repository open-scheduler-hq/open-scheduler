"""Booking links without a login (M10 spec §6.5): the links, what visitors asked for through them, and the hashes of
both's codes, in a system table where a public route finds the tenant.

Revision ID: 0006
Revises: 0005
Create Date: 2026-12-29 15:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import open_scheduler.storage.types

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UTC = open_scheduler.storage.types.UTCDateTime


def upgrade() -> None:
    op.create_table(
        "osp_products_booking_link",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("target_id", sa.Uuid(), nullable=False),
        sa.Column("code_sealed", sa.Text(), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("needs_approval", sa.Boolean(), nullable=False),
        sa.Column("max_minutes", sa.Integer(), nullable=True),
        sa.Column("max_days_ahead", sa.Integer(), nullable=True),
        sa.Column("last_day", sa.Date(), nullable=True),
        sa.Column("privacy_url", sa.String(length=500), nullable=True),
        sa.Column("created_by", sa.String(length=255), nullable=False),
        sa.Column("created_at", _UTC(timezone=True), nullable=False),
        sa.Column("updated_at", _UTC(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osp_products_booking_link")),
        sa.UniqueConstraint("tenant_id", "kind", "target_id", name="uq_osp_products_booking_link_target"),
    )
    op.create_table(
        "osp_products_visit",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("link_id", sa.Uuid(), nullable=False),
        sa.Column("link_code", sa.String(length=64), nullable=False),
        sa.Column("resource_id", sa.Uuid(), nullable=False),
        sa.Column("start_at", _UTC(timezone=True), nullable=False),
        sa.Column("end_at", _UTC(timezone=True), nullable=False),
        sa.Column("amount", open_scheduler.storage.types.DecimalType(), nullable=True),
        sa.Column("locale", sa.String(length=8), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=True),
        sa.Column("email", sa.String(length=320), nullable=True),
        sa.Column("email_key", sa.String(length=320), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("code_sealed", sa.Text(), nullable=True),
        sa.Column("emailed", sa.Boolean(), nullable=False),
        sa.Column("confirmed_at", _UTC(timezone=True), nullable=True),
        sa.Column("guest_id", sa.Uuid(), nullable=True),
        sa.Column("booking_id", sa.Uuid(), nullable=True),
        sa.Column("leaving", sa.Boolean(), nullable=False),
        sa.Column("client", sa.String(length=64), nullable=True),
        sa.Column("created_at", _UTC(timezone=True), nullable=False),
        sa.Column("updated_at", _UTC(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osp_products_visit")),
        sa.UniqueConstraint("tenant_id", "booking_id", name="uq_osp_products_visit_booking"),
    )
    op.create_index("ix_osp_products_visit_link", "osp_products_visit", ["tenant_id", "link_id", "created_at"])
    op.create_index("ix_osp_products_visit_email", "osp_products_visit", ["tenant_id", "email_key"])
    op.create_index("ix_osp_products_visit_client", "osp_products_visit", ["tenant_id", "client"])
    op.create_table(
        "osp_products_link_code",
        sa.Column("hash", sa.String(length=64), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("row_id", sa.Uuid(), nullable=False),
        sa.PrimaryKeyConstraint("hash", name=op.f("pk_osp_products_link_code")),
    )
    op.create_index("ix_osp_products_link_code_row", "osp_products_link_code", ["tenant_id", "row_id"])


def downgrade() -> None:
    op.drop_index("ix_osp_products_link_code_row", table_name="osp_products_link_code")
    op.drop_table("osp_products_link_code")
    op.drop_index("ix_osp_products_visit_client", table_name="osp_products_visit")
    op.drop_index("ix_osp_products_visit_email", table_name="osp_products_visit")
    op.drop_index("ix_osp_products_visit_link", table_name="osp_products_visit")
    op.drop_table("osp_products_visit")
    op.drop_table("osp_products_booking_link")
