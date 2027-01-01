"""Gantt plans (M12 spec §4.2): plans, their tasks, links, members, marked periods, views, templates and changes.
Times are whole numbers: a day number, or minutes since 1970 UTC.

Revision ID: 0007
Revises: 0006
Create Date: 2027-01-01 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import open_scheduler.storage.types

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UTC = open_scheduler.storage.types.UTCDateTime
_JSON = open_scheduler.storage.types.JSONType
_NAMES = ("plan", "task", "link", "member", "period", "view", "template", "change")
_INDEXES = (
    ("plan_workspace", "plan", ["tenant_id", "workspace_id"]),
    ("task_plan", "task", ["tenant_id", "plan_id", "position"]),
    ("member_account", "member", ["tenant_id", "user_id"]),
    ("period_plan", "period", ["tenant_id", "plan_id"]),
    ("view_workspace", "view", ["tenant_id", "workspace_id"]),
    ("view_plan", "view", ["tenant_id", "plan_id", "owner_id"]),
    ("view_owner", "view", ["tenant_id", "owner_id"]),
    ("template_workspace", "template", ["tenant_id", "workspace_id"]),
    ("change_user", "change", ["tenant_id", "user_id", "plan_id", "revision"]),
)


def _table(name: str, *columns: sa.Column[object], unique: tuple[str, ...] = (), unique_name: str = "") -> None:
    table = f"osp_products_gantt_{name}"
    constraints = [sa.UniqueConstraint(*unique, name=unique_name)] if unique else []
    op.create_table(
        table,
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        *columns,
        sa.Column("created_at", _UTC(timezone=True), nullable=False),
        sa.Column("updated_at", _UTC(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{table}")),
        *constraints,
    )


def upgrade() -> None:
    _table(
        "plan",
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("color", sa.String(7), nullable=False),
        sa.Column("unit", sa.String(8), nullable=False),
        sa.Column("time_zone", sa.String(64), nullable=True),
        sa.Column("direction", sa.String(16), nullable=False),
        sa.Column("anchor", sa.BigInteger(), nullable=False),
        sa.Column("owner_id", sa.String(255), nullable=True),
        sa.Column("access", sa.String(16), nullable=False),
        sa.Column("settings", _JSON, nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("archived", sa.Boolean(), nullable=False),
        sa.Column("start", sa.BigInteger(), nullable=True),
        sa.Column("finish", sa.BigInteger(), nullable=True),
        sa.Column("progress", sa.Integer(), nullable=False),
    )
    _table(
        "task",
        sa.Column("plan_id", sa.Uuid(), nullable=False),
        sa.Column("parent_id", sa.Uuid(), nullable=True),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("note", sa.Text(), nullable=False),
        sa.Column("milestone", sa.Boolean(), nullable=False),
        sa.Column("milestone_at", sa.String(8), nullable=False),
        sa.Column("duration", sa.Integer(), nullable=False),
        sa.Column("bound", sa.BigInteger(), nullable=True),
        sa.Column("fixed", sa.Boolean(), nullable=False),
        sa.Column("unscheduled", sa.Boolean(), nullable=False),
        sa.Column("parked", sa.Boolean(), nullable=False),
        sa.Column("deadline", sa.BigInteger(), nullable=True),
        sa.Column("status", sa.String(64), nullable=True),
        sa.Column("progress", sa.Integer(), nullable=False),
        sa.Column("color", sa.String(7), nullable=True),
        sa.Column("shared", sa.Boolean(), nullable=False),
        sa.Column("fields", _JSON, nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("start", sa.BigInteger(), nullable=True),
        sa.Column("finish", sa.BigInteger(), nullable=True),
        sa.Column("slack", sa.BigInteger(), nullable=True),
        sa.Column("critical", sa.Boolean(), nullable=False),
        sa.Column("held_by", sa.String(16), nullable=True),
        sa.Column("held_link_id", sa.Uuid(), nullable=True),
    )
    _table(
        "link",
        sa.Column("plan_id", sa.Uuid(), nullable=False),
        sa.Column("source_id", sa.Uuid(), nullable=False),
        sa.Column("target_id", sa.Uuid(), nullable=False),
        sa.Column("type", sa.String(2), nullable=False),
        sa.Column("lag", sa.Integer(), nullable=False),
        sa.Column("broken", sa.Boolean(), nullable=False),
        unique=("tenant_id", "plan_id", "source_id", "target_id"),
        unique_name="uq_osp_products_gantt_link_ends",
    )
    _table(
        "member",
        sa.Column("plan_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.String(255), nullable=False),
        sa.Column("role", sa.String(16), nullable=False),
        unique=("tenant_id", "plan_id", "user_id"),
        unique_name="uq_osp_products_gantt_member_user",
    )
    _table(
        "period",
        sa.Column("plan_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("color", sa.String(7), nullable=False),
        sa.Column("start", sa.BigInteger(), nullable=False),
        sa.Column("finish", sa.BigInteger(), nullable=False),
    )
    _table(
        "view",
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("plan_id", sa.Uuid(), nullable=True),
        sa.Column("owner_id", sa.String(255), nullable=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("settings", _JSON, nullable=False),
    )
    _table(
        "template",
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("document", _JSON, nullable=False),
    )
    _table(
        "change",
        sa.Column("plan_id", sa.Uuid(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.String(255), nullable=True),
        sa.Column("kind", sa.String(8), nullable=False),
        sa.Column("undoes_id", sa.Uuid(), nullable=True),
        sa.Column("before", _JSON, nullable=False),
        sa.Column("after", _JSON, nullable=False),
        sa.Column("summary", _JSON, nullable=False),
        sa.Column("skipped", sa.Boolean(), nullable=False),
        unique=("tenant_id", "plan_id", "revision"),
        unique_name="uq_osp_products_gantt_change_revision",
    )
    for index, table, columns in _INDEXES:
        op.create_index(f"ix_osp_products_gantt_{index}", f"osp_products_gantt_{table}", columns)


def downgrade() -> None:
    for index, table, _ in reversed(_INDEXES):
        op.drop_index(f"ix_osp_products_gantt_{index}", table_name=f"osp_products_gantt_{table}")
    for name in reversed(_NAMES):
        op.drop_table(f"osp_products_gantt_{name}")
