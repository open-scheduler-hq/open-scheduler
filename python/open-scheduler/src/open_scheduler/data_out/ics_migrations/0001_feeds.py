"""The `ics` plugin's first revision: calendar feeds (M4 spec §12) and the hashes of their secrets.

`osp_ics_feed` is tenant-scoped; its id lists are JSON. `osp_ics_secret` is a system table, outside the tenant filter,
where the public route finds a secret's tenant, feed and owner; its key to the feed holds the tenant, as the core's keys
do, and cascades, so the database deletes a feed's secret with it. Downgrading drops both.

The library supplies the Alembic environment; the history is the plugin's own, in `osp_ics_alembic_version`.
Generated with Alembic's autogenerate against the plugin's models, then tidied.

Revision ID: 0001
Revises:
Create Date: 2026-12-04 13:45:05.365103
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import open_scheduler.storage.types

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def _time(name: str, *, nullable: bool = False) -> sa.Column[object]:
    return sa.Column(name, open_scheduler.storage.types.UTCDateTime(), nullable=nullable)


def upgrade() -> None:
    op.create_table(
        "osp_ics_feed",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("owner", sa.String(length=255), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("workspace_ids", _json(), nullable=False),
        sa.Column("mine", sa.Boolean(), nullable=False),
        sa.Column("resource_ids", _json(), nullable=False),
        sa.Column("booking_type_ids", _json(), nullable=False),
        sa.Column("statuses", _json(), nullable=False),
        sa.Column("details", sa.Boolean(), nullable=False),
        sa.Column("include_private", sa.Boolean(), nullable=False),
        sa.Column("locale", sa.String(length=35), nullable=False),
        _time("last_fetched_at", nullable=True),
        _time("created_at"),
        _time("updated_at"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osp_ics_feed")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_osp_ics_feed_tenant_id_id")),
    )
    op.create_index("ix_osp_ics_feed_owner", "osp_ics_feed", ["tenant_id", "owner"])
    op.create_table(
        "osp_ics_secret",
        sa.Column("hash", sa.String(length=64), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("feed_id", sa.Uuid(), nullable=False),
        sa.Column("owner", sa.String(length=255), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id", "feed_id"],
            ["osp_ics_feed.tenant_id", "osp_ics_feed.id"],
            name=op.f("fk_osp_ics_secret_tenant_id_feed_id_osp_ics_feed"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("hash", name=op.f("pk_osp_ics_secret")),
    )
    op.create_index("ix_osp_ics_secret_feed", "osp_ics_secret", ["tenant_id", "feed_id"])


def downgrade() -> None:
    op.drop_index("ix_osp_ics_secret_feed", table_name="osp_ics_secret")
    op.drop_table("osp_ics_secret")
    op.drop_index("ix_osp_ics_feed_owner", table_name="osp_ics_feed")
    op.drop_table("osp_ics_feed")
