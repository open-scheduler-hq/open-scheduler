"""Resource planning (M10 spec §7): the plan's "Open roles" group, its clients, and its projects' client, dates,
status and budget.

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-22 09:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import open_scheduler.storage.types

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UTC = open_scheduler.storage.types.UTCDateTime


def _table(name: str, *columns: sa.Column[object], unique: tuple[str, ...] = (), unique_name: str = "") -> None:
    constraints = [sa.UniqueConstraint(*unique, name=unique_name)] if unique else []
    op.create_table(
        name,
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        *columns,
        sa.Column("created_at", _UTC(timezone=True), nullable=False),
        sa.Column("updated_at", _UTC(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{name}")),
        *constraints,
    )


def upgrade() -> None:
    _table(
        "osp_products_planning_plan",
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("open_roles_node_id", sa.Uuid(), nullable=True),
        sa.Column("hours_per_day", sa.Numeric(12, 4), nullable=False),
        unique=("tenant_id", "workspace_id"),
        unique_name="uq_osp_products_planning_plan_workspace",
    )
    _table(
        "osp_products_planning_client",
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("color", sa.String(7), nullable=False),
    )
    op.create_index(
        "ix_osp_products_planning_client_workspace", "osp_products_planning_client", ["tenant_id", "workspace_id"]
    )
    _table(
        "osp_products_planning_project",
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("booking_type_id", sa.Uuid(), nullable=False),
        sa.Column("client_id", sa.Uuid(), nullable=True),
        sa.Column("start_date", sa.Date(), nullable=True),
        sa.Column("end_date", sa.Date(), nullable=True),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("budget_quota_id", sa.Uuid(), nullable=True),
        unique=("tenant_id", "booking_type_id"),
        unique_name="uq_osp_products_planning_project_type",
    )
    op.create_index(
        "ix_osp_products_planning_project_client", "osp_products_planning_project", ["tenant_id", "client_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_osp_products_planning_project_client", table_name="osp_products_planning_project")
    op.drop_table("osp_products_planning_project")
    op.drop_index("ix_osp_products_planning_client_workspace", table_name="osp_products_planning_client")
    op.drop_table("osp_products_planning_client")
    op.drop_table("osp_products_planning_plan")
