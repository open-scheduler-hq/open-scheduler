"""Jobs and webhooks (M3 part D): the job table that workers run, webhooks, and the log of delivery attempts.

All three start empty. `os_job` is a system table, like the event counter: it has a `tenant_id` but no tenant keys,
since workers claim every tenant's jobs. Downgrading drops the three tables.

Revision ID: 0008
Revises: 0007
Create Date: 2026-12-03 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import open_scheduler.storage.types

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def _time(name: str, *, nullable: bool = False) -> sa.Column[object]:
    return sa.Column(name, open_scheduler.storage.types.UTCDateTime(), nullable=nullable)


def upgrade() -> None:
    op.create_table(
        "os_job",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("kind", sa.String(length=64), nullable=False),
        sa.Column("lane", sa.String(length=255), nullable=True),
        sa.Column("payload", _json(), nullable=False),
        _time("run_at"),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("last_error", sa.Text(), nullable=True),
        _time("locked_until", nullable=True),
        _time("created_at"),
        _time("finished_at", nullable=True),
        sa.CheckConstraint("status IN ('queued', 'running', 'done', 'failed')", name=op.f("ck_os_job_status")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_job")),
    )
    op.create_index("ix_os_job_due", "os_job", ["status", "run_at"])
    op.create_index("ix_os_job_lane", "os_job", ["lane", "status", "run_at"])
    op.create_table(
        "os_webhook",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("url", sa.String(length=2048), nullable=False),
        sa.Column("events", _json(), nullable=False),
        sa.Column("workspace_ids", _json(), nullable=False),
        sa.Column("include_private", sa.Boolean(), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("secret", sa.String(length=64), nullable=False),
        _time("secret_rotated_at", nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("metadata", _json(), nullable=False),
        sa.Column("external_id", sa.String(length=255), nullable=True),
        _time("created_at"),
        _time("updated_at"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_webhook")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_webhook_tenant_id_id")),
        sa.UniqueConstraint("tenant_id", "external_id", name=op.f("uq_os_webhook_tenant_id_external_id")),
    )
    op.create_table(
        "os_webhook_attempt",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("webhook_id", sa.Uuid(), nullable=False),
        sa.Column("message_id", sa.Uuid(), nullable=False),
        sa.Column("type", sa.String(length=64), nullable=False),
        sa.Column("attempt", sa.Integer(), nullable=False),
        _time("attempted_at"),
        sa.Column("duration_ms", sa.Integer(), nullable=False),
        sa.Column("status_code", sa.Integer(), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("response", sa.Text(), nullable=False),
        sa.Column("succeeded", sa.Boolean(), nullable=False),
        sa.Column("private", sa.Boolean(), nullable=False),
        _time("created_at"),
        _time("updated_at"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "webhook_id"],
            ["os_webhook.tenant_id", "os_webhook.id"],
            name=op.f("fk_os_webhook_attempt_tenant_id_webhook_id_os_webhook"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_webhook_attempt")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_webhook_attempt_tenant_id_id")),
    )
    op.create_index("ix_os_webhook_attempt_webhook", "os_webhook_attempt", ["tenant_id", "webhook_id", "attempted_at"])


def downgrade() -> None:
    op.drop_index("ix_os_webhook_attempt_webhook", table_name="os_webhook_attempt")
    op.drop_table("os_webhook_attempt")
    op.drop_table("os_webhook")
    op.drop_index("ix_os_job_lane", table_name="os_job")
    op.drop_index("ix_os_job_due", table_name="os_job")
    op.drop_table("os_job")
