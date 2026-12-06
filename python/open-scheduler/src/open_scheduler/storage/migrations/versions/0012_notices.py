"""Notices (M7 spec §2.2, §2.6): `os_notice`, one per event and notice kind, and `os_notice_recipient`, one per notice
and user, with whether it's in their inbox and when they read it. Both start empty. Downgrading drops them.

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-06 14:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import open_scheduler.storage.types

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def _time(name: str, *, nullable: bool = False) -> sa.Column[object]:
    return sa.Column(name, open_scheduler.storage.types.UTCDateTime(), nullable=nullable)


def upgrade() -> None:
    op.create_table(
        "os_notice",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("kind", sa.String(length=64), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=True),
        sa.Column("subject_kind", sa.String(length=32), nullable=False),
        sa.Column("subject_id", sa.Uuid(), nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=False),
        sa.Column("event_seq", sa.BigInteger(), nullable=False),
        sa.Column("write_id", sa.Uuid(), nullable=True),
        sa.Column("actor", sa.String(length=255), nullable=False),
        sa.Column("comment", sa.Text(), nullable=True),
        sa.Column("values", _json(), nullable=False),
        _time("created_at"),
        _time("updated_at"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_notice")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_notice_tenant_id_id")),
        sa.UniqueConstraint("tenant_id", "event_id", "kind", name=op.f("uq_os_notice_tenant_id_event_id_kind")),
    )
    op.create_index("ix_os_notice_created_at", "os_notice", ["tenant_id", "created_at"])
    op.create_table(
        "os_notice_recipient",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("notice_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.String(length=255), nullable=False),
        sa.Column("inbox", sa.Boolean(), nullable=False),
        _time("read_at", nullable=True),
        _time("created_at"),
        _time("updated_at"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "notice_id"],
            ["os_notice.tenant_id", "os_notice.id"],
            name=op.f("fk_os_notice_recipient_tenant_id_notice_id_os_notice"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_notice_recipient")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_notice_recipient_tenant_id_id")),
        sa.UniqueConstraint(
            "tenant_id", "notice_id", "user_id", name=op.f("uq_os_notice_recipient_tenant_id_notice_id_user_id")
        ),
    )
    op.create_index("ix_os_notice_recipient_user", "os_notice_recipient", ["tenant_id", "user_id", "read_at"])


def downgrade() -> None:
    op.drop_index("ix_os_notice_recipient_user", table_name="os_notice_recipient")
    op.drop_table("os_notice_recipient")
    op.drop_index("ix_os_notice_created_at", table_name="os_notice")
    op.drop_table("os_notice")
