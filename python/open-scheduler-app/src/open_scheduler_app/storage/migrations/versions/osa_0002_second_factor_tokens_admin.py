"""The second factor, API tokens, re-authentication and the admin API's columns (M7 part D).

Revision ID: osa_0002
Revises: osa_0001
Create Date: 2026-12-07 22:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import open_scheduler.storage.types

revision: str = "osa_0002"
down_revision: str | None = "osa_0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.create_table(
        "osa_recovery_code",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("used_at", open_scheduler.storage.types.UTCDateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ["user_id"], ["osa_user.id"], name=op.f("fk_osa_recovery_code_user_id_osa_user"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osa_recovery_code")),
        sa.UniqueConstraint("user_id", "code_hash", name=op.f("uq_osa_recovery_code_user_id_code_hash")),
    )
    op.create_index(op.f("ix_osa_recovery_code_user_id"), "osa_recovery_code", ["user_id"], unique=False)
    op.create_table(
        "osa_api_token",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("organization_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("hint", sa.String(length=8), nullable=False),
        sa.Column("read_only", sa.Boolean(), nullable=False),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("last_used_at", open_scheduler.storage.types.UTCDateTime(), nullable=True),
        sa.Column("ends_at", open_scheduler.storage.types.UTCDateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ["organization_id", "user_id"],
            ["osa_membership.organization_id", "osa_membership.user_id"],
            name=op.f("fk_osa_api_token_organization_id_user_id_osa_membership"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["organization_id"],
            ["osa_organization.id"],
            name=op.f("fk_osa_api_token_organization_id_osa_organization"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["osa_user.id"], name=op.f("fk_osa_api_token_user_id_osa_user"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osa_api_token")),
        sa.UniqueConstraint("token_hash", name=op.f("uq_osa_api_token_token_hash")),
    )
    op.create_index(op.f("ix_osa_api_token_organization_id"), "osa_api_token", ["organization_id"], unique=False)
    op.create_index(op.f("ix_osa_api_token_user_id"), "osa_api_token", ["user_id"], unique=False)

    with op.batch_alter_table("osa_user") as batch:
        batch.add_column(sa.Column("totp_secret", sa.Text(), nullable=True))
        batch.add_column(sa.Column("totp_enabled_at", open_scheduler.storage.types.UTCDateTime(), nullable=True))
        batch.add_column(sa.Column("totp_last_step", sa.BigInteger(), nullable=True))
        batch.add_column(sa.Column("last_sign_in_at", open_scheduler.storage.types.UTCDateTime(), nullable=True))
        batch.add_column(sa.Column("last_sign_in_how", sa.String(length=32), nullable=True))
    with op.batch_alter_table("osa_organization") as batch:
        batch.add_column(sa.Column("settings", _JSON, server_default=sa.text("'{}'"), nullable=False))
        batch.add_column(sa.Column("auto_join_domains", _JSON, server_default=sa.text("'[]'"), nullable=False))
    with op.batch_alter_table("osa_one_time_code") as batch:
        batch.add_column(sa.Column("failures", sa.Integer(), server_default=sa.text("0"), nullable=False))
    with op.batch_alter_table("osa_invitation") as batch:
        batch.add_column(sa.Column("owner", sa.Boolean(), server_default=sa.false(), nullable=False))
    # A session's last proof is its sign-in until part D: added empty, filled, then required.
    with op.batch_alter_table("osa_session") as batch:
        batch.add_column(sa.Column("reauthenticated_at", open_scheduler.storage.types.UTCDateTime(), nullable=True))
    op.execute(sa.text("UPDATE osa_session SET reauthenticated_at = created_at"))
    with op.batch_alter_table("osa_session") as batch:
        batch.alter_column(
            "reauthenticated_at", existing_type=open_scheduler.storage.types.UTCDateTime(), nullable=False
        )


def downgrade() -> None:
    with op.batch_alter_table("osa_session") as batch:
        batch.drop_column("reauthenticated_at")
    with op.batch_alter_table("osa_invitation") as batch:
        batch.drop_column("owner")
    with op.batch_alter_table("osa_one_time_code") as batch:
        batch.drop_column("failures")
    with op.batch_alter_table("osa_organization") as batch:
        batch.drop_column("auto_join_domains")
        batch.drop_column("settings")
    with op.batch_alter_table("osa_user") as batch:
        batch.drop_column("last_sign_in_how")
        batch.drop_column("last_sign_in_at")
        batch.drop_column("totp_last_step")
        batch.drop_column("totp_enabled_at")
        batch.drop_column("totp_secret")
    op.drop_index(op.f("ix_osa_api_token_user_id"), table_name="osa_api_token")
    op.drop_index(op.f("ix_osa_api_token_organization_id"), table_name="osa_api_token")
    op.drop_table("osa_api_token")
    op.drop_index(op.f("ix_osa_recovery_code_user_id"), table_name="osa_recovery_code")
    op.drop_table("osa_recovery_code")
