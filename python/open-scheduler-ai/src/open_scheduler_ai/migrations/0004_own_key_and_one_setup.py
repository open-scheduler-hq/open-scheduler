"""The use of an organization's own key counted apart (CLAUDE.md §5: never metered, so the instance neither caps nor
sees it), and one queued or running setup per organization.

The counts so far can't tell the keys apart: they stay as the instance's. Where an organization has more than one
setup queued or running, the earliest stays and the rest end as `ai.setup_busy` (their turns then find nothing to do).

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-22 18:00:00.000000
"""

from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

import open_scheduler.storage.types

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UTC = open_scheduler.storage.types.UTCDateTime
_JSON = open_scheduler.storage.types.JSONType
_RUNNING = ("queued", "writing", "checking", "repairing")
_WHERE = "state IN ('queued', 'writing', 'checking', 'repairing')"


def upgrade() -> None:
    with op.batch_alter_table("osp_ai_usage") as batch:
        batch.add_column(sa.Column("own_key", sa.Boolean(), nullable=False, server_default=sa.false()))
        batch.drop_constraint("pk_osp_ai_usage", type_="primary")
        batch.create_primary_key("pk_osp_ai_usage", ["tenant_id", "day", "feature", "own_key"])
    setup = sa.table(
        "osp_ai_setup",
        sa.column("id", sa.Uuid()),
        sa.column("tenant_id", sa.String()),
        sa.column("state", sa.String()),
        sa.column("errors", _JSON),
        sa.column("created_at", _UTC(timezone=True)),
        sa.column("finished_at", _UTC(timezone=True)),
    )
    connection = op.get_bind()
    rows = connection.execute(
        sa.select(setup.c.id, setup.c.tenant_id)
        .where(setup.c.state.in_(_RUNNING))
        .order_by(setup.c.tenant_id, setup.c.created_at, setup.c.id)
    ).all()
    first: dict[str, object] = {}
    for row in rows:
        first.setdefault(row.tenant_id, row.id)
    busy = [row.id for row in rows if first[row.tenant_id] != row.id]
    if busy:
        connection.execute(
            sa.update(setup)
            .where(setup.c.id.in_(busy))
            .values(
                state="failed",
                errors=[{"code": "ai.setup_busy", "path": [], "params": {}}],
                finished_at=datetime.now(UTC),
            )
        )
    op.create_index(
        "uq_osp_ai_setup_tenant_id_running",
        "osp_ai_setup",
        ["tenant_id"],
        unique=True,
        sqlite_where=sa.text(_WHERE),
        postgresql_where=sa.text(_WHERE),
    )


def downgrade() -> None:
    op.drop_index("uq_osp_ai_setup_tenant_id_running", table_name="osp_ai_setup")
    op.execute(sa.text("DELETE FROM osp_ai_usage WHERE own_key"))
    with op.batch_alter_table("osp_ai_usage") as batch:
        batch.drop_constraint("pk_osp_ai_usage", type_="primary")
        batch.create_primary_key("pk_osp_ai_usage", ["tenant_id", "day", "feature"])
        batch.drop_column("own_key")
