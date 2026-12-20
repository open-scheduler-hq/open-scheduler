"""The products plugin's first revision (M10 spec §4): People's directory, locations, the products' team groups, former
people, link conflicts and the nightly check's report.

Revision ID: 0001
Revises:
Create Date: 2026-12-20 12:00:00.000000
"""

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


def _table(name: str, *columns: sa.Column[object], unique: tuple[str, ...], unique_name: str) -> None:
    op.create_table(
        name,
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        *columns,
        sa.Column("created_at", _UTC(timezone=True), nullable=False),
        sa.Column("updated_at", _UTC(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{name}")),
        sa.UniqueConstraint(*unique, name=unique_name),
    )


def upgrade() -> None:
    _table(
        "osp_products_directory",
        sa.Column("person_type_id", sa.Uuid(), nullable=False),
        sa.Column("first_location_id", sa.Uuid(), nullable=True),
        sa.Column("language", sa.String(8), nullable=False),
        unique=("tenant_id",),
        unique_name="uq_osp_products_directory_tenant_id",
    )
    _table(
        "osp_products_location",
        sa.Column("calendar_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        unique=("tenant_id", "calendar_id"),
        unique_name="uq_osp_products_location_calendar",
    )
    _table(
        "osp_products_team_node",
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("team", sa.String(length=200), nullable=False),
        sa.Column("node_id", sa.Uuid(), nullable=False),
        unique=("tenant_id", "workspace_id", "team"),
        unique_name="uq_osp_products_team_node_team",
    )
    _table(
        "osp_products_former",
        sa.Column("resource_id", sa.Uuid(), nullable=False),
        unique=("tenant_id", "resource_id"),
        unique_name="uq_osp_products_former_resource",
    )
    _table(
        "osp_products_link_conflict",
        sa.Column("resource_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.String(length=255), nullable=False),
        sa.Column("found_at", _UTC(timezone=True), nullable=False),
        unique=("tenant_id", "resource_id"),
        unique_name="uq_osp_products_link_conflict_resource",
    )
    _table(
        "osp_products_people_check",
        sa.Column("ran_at", _UTC(timezone=True), nullable=False),
        sa.Column("repaired", _JSON, nullable=False),
        unique=("tenant_id",),
        unique_name="uq_osp_products_people_check_tenant_id",
    )


def downgrade() -> None:
    for name in (
        "osp_products_people_check",
        "osp_products_link_conflict",
        "osp_products_former",
        "osp_products_team_node",
        "osp_products_location",
        "osp_products_directory",
    ):
        op.drop_table(name)
