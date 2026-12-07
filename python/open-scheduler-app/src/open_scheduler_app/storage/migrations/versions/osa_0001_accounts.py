"""Accounts, organizations, groups, sessions, one-time codes, invitations, throttling and settings (M7 part C).

Revision ID: osa_0001
Revises:
Create Date: 2026-12-07 17:21:42.511809
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import open_scheduler.storage.types

revision: str = "osa_0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "osa_organization",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osa_organization")),
    )
    op.create_table(
        "osa_setting",
        sa.Column("key", sa.String(length=64), nullable=False),
        sa.Column("value", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=True),
        sa.PrimaryKeyConstraint("key", name=op.f("pk_osa_setting")),
    )
    op.create_table(
        "osa_throttle",
        sa.Column("key_hash", sa.String(length=64), nullable=False),
        sa.Column("window_start", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("failures", sa.Integer(), nullable=False),
        sa.Column("blocked_until", open_scheduler.storage.types.UTCDateTime(), nullable=True),
        sa.Column("succeeded_at", open_scheduler.storage.types.UTCDateTime(), nullable=True),
        sa.PrimaryKeyConstraint("key_hash", name=op.f("pk_osa_throttle")),
    )
    op.create_table(
        "osa_user",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("email_key", sa.String(length=320), nullable=False),
        sa.Column("email_verified_at", open_scheduler.storage.types.UTCDateTime(), nullable=True),
        sa.Column("display_name", sa.String(length=100), nullable=False),
        sa.Column("locale", sa.String(length=35), nullable=True),
        sa.Column("time_zone", sa.String(length=64), nullable=True),
        sa.Column("password_hash", sa.String(length=255), nullable=True),
        sa.Column("instance_admin", sa.Boolean(), nullable=False),
        sa.Column("disabled_at", open_scheduler.storage.types.UTCDateTime(), nullable=True),
        sa.Column("password_changed_at", open_scheduler.storage.types.UTCDateTime(), nullable=True),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osa_user")),
        sa.UniqueConstraint("email_key", name=op.f("uq_osa_user_email_key")),
    )
    op.create_table(
        "osa_group",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organization_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("description", sa.String(length=500), nullable=False),
        sa.Column("source", sa.String(length=64), nullable=False),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organization_id"],
            ["osa_organization.id"],
            name=op.f("fk_osa_group_organization_id_osa_organization"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osa_group")),
        sa.UniqueConstraint("organization_id", "name", name=op.f("uq_osa_group_organization_id_name")),
    )
    op.create_index(op.f("ix_osa_group_organization_id"), "osa_group", ["organization_id"])

    op.create_table(
        "osa_invitation",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("organization_id", sa.Uuid(), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("email_key", sa.String(length=320), nullable=False),
        sa.Column("invited_by", sa.Uuid(), nullable=True),
        sa.Column("groups", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False),
        sa.Column("roles", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False),
        sa.Column("code_hash", sa.String(length=64), nullable=True),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("ends_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("accepted_at", open_scheduler.storage.types.UTCDateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ["invited_by"], ["osa_user.id"], name=op.f("fk_osa_invitation_invited_by_osa_user"), ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["organization_id"],
            ["osa_organization.id"],
            name=op.f("fk_osa_invitation_organization_id_osa_organization"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osa_invitation")),
    )
    op.create_index(op.f("ix_osa_invitation_organization_id"), "osa_invitation", ["organization_id"])

    op.create_table(
        "osa_membership",
        sa.Column("organization_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("joined_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organization_id"],
            ["osa_organization.id"],
            name=op.f("fk_osa_membership_organization_id_osa_organization"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["osa_user.id"], name=op.f("fk_osa_membership_user_id_osa_user"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("organization_id", "user_id", name=op.f("pk_osa_membership")),
    )
    op.create_index(op.f("ix_osa_membership_user_id"), "osa_membership", ["user_id"])

    op.create_table(
        "osa_one_time_code",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(length=32), nullable=False),
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=True),
        sa.Column("email", sa.String(length=320), nullable=True),
        sa.Column("organization_id", sa.Uuid(), nullable=True),
        sa.Column("data", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=True),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("ends_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("used_at", open_scheduler.storage.types.UTCDateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ["organization_id"],
            ["osa_organization.id"],
            name=op.f("fk_osa_one_time_code_organization_id_osa_organization"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["osa_user.id"], name=op.f("fk_osa_one_time_code_user_id_osa_user"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osa_one_time_code")),
        sa.UniqueConstraint("code_hash", name=op.f("uq_osa_one_time_code_code_hash")),
    )
    op.create_index(op.f("ix_osa_one_time_code_user_id"), "osa_one_time_code", ["user_id"])

    op.create_table(
        "osa_session",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("id_hash", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("organization_id", sa.Uuid(), nullable=True),
        sa.Column("how", sa.String(length=32), nullable=False),
        sa.Column("csrf_token", sa.String(length=64), nullable=False),
        sa.Column("address", sa.String(length=64), nullable=False),
        sa.Column("user_agent", sa.String(length=256), nullable=False),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("last_seen_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("ends_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organization_id"],
            ["osa_organization.id"],
            name=op.f("fk_osa_session_organization_id_osa_organization"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["osa_user.id"], name=op.f("fk_osa_session_user_id_osa_user"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osa_session")),
        sa.UniqueConstraint("id_hash", name=op.f("uq_osa_session_id_hash")),
    )
    op.create_index(op.f("ix_osa_session_user_id"), "osa_session", ["user_id"])

    op.create_table(
        "osa_group_member",
        sa.Column("group_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(
            ["group_id"], ["osa_group.id"], name=op.f("fk_osa_group_member_group_id_osa_group"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["osa_user.id"], name=op.f("fk_osa_group_member_user_id_osa_user"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("group_id", "user_id", name=op.f("pk_osa_group_member")),
    )
    op.create_index(op.f("ix_osa_group_member_user_id"), "osa_group_member", ["user_id"])

    # The rows the app locks always exist (decision 13): the setup's state, and the secret key's fingerprint, SQL
    # NULL until the first start stores it.
    setting = sa.table("osa_setting", sa.column("key", sa.String()), sa.column("value", sa.JSON()))
    op.bulk_insert(setting, [{"key": "setup", "value": {"step": "none"}}])
    op.execute(setting.insert().values(key="secret_key", value=sa.null()))


def downgrade() -> None:
    op.drop_index(op.f("ix_osa_group_member_user_id"), table_name="osa_group_member")

    op.drop_table("osa_group_member")
    op.drop_index(op.f("ix_osa_session_user_id"), table_name="osa_session")

    op.drop_table("osa_session")
    op.drop_index(op.f("ix_osa_one_time_code_user_id"), table_name="osa_one_time_code")

    op.drop_table("osa_one_time_code")
    op.drop_index(op.f("ix_osa_membership_user_id"), table_name="osa_membership")

    op.drop_table("osa_membership")
    op.drop_index(op.f("ix_osa_invitation_organization_id"), table_name="osa_invitation")

    op.drop_table("osa_invitation")
    op.drop_index(op.f("ix_osa_group_organization_id"), table_name="osa_group")

    op.drop_table("osa_group")
    op.drop_table("osa_user")
    op.drop_table("osa_throttle")
    op.drop_table("osa_setting")
    op.drop_table("osa_organization")
