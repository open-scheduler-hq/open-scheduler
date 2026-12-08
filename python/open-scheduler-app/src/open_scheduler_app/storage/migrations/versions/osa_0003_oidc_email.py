"""OIDC providers and identities, notification preferences and queued emails (M7 part E).

Revision ID: osa_0003
Revises: osa_0002
Create Date: 2026-12-08 01:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import open_scheduler.storage.types

revision: str = "osa_0003"
down_revision: str | None = "osa_0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")
_TIME = open_scheduler.storage.types.UTCDateTime


def upgrade() -> None:
    op.create_table(
        "osa_oidc_provider",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("slug", sa.String(length=40), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("issuer", sa.String(length=2048), nullable=False),
        sa.Column("client_id", sa.String(length=255), nullable=False),
        sa.Column("client_secret", sa.Text(), nullable=True),
        sa.Column("scopes", _JSON, nullable=False),
        sa.Column("email_verified_claim", sa.String(length=255), nullable=False),
        sa.Column("allow_sign_up", sa.Boolean(), nullable=False),
        sa.Column("link_by_email", sa.Boolean(), nullable=False),
        sa.Column("checks_second_factor", sa.Boolean(), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("organization_id", sa.Uuid(), nullable=True),
        sa.Column("default_groups", _JSON, nullable=False),
        sa.Column("groups_claim", sa.String(length=255), nullable=True),
        sa.Column("sync_groups", sa.Boolean(), nullable=False),
        sa.Column("created_at", _TIME(), nullable=False),
        sa.Column("updated_at", _TIME(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organization_id"],
            ["osa_organization.id"],
            name=op.f("fk_osa_oidc_provider_organization_id_osa_organization"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osa_oidc_provider")),
        sa.UniqueConstraint("slug", name=op.f("uq_osa_oidc_provider_slug")),
    )
    op.create_table(
        "osa_identity",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("provider", sa.String(length=40), nullable=False),
        sa.Column("issuer", sa.String(length=2048), nullable=False),
        sa.Column("subject", sa.String(length=255), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=True),
        sa.Column("created_at", _TIME(), nullable=False),
        sa.Column("last_used_at", _TIME(), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"], ["osa_user.id"], name=op.f("fk_osa_identity_user_id_osa_user"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osa_identity")),
        sa.UniqueConstraint("provider", "issuer", "subject", name=op.f("uq_osa_identity_provider_issuer_subject")),
        sa.UniqueConstraint("user_id", "provider", "issuer", name=op.f("uq_osa_identity_user_id_provider_issuer")),
    )
    op.create_index(op.f("ix_osa_identity_user_id"), "osa_identity", ["user_id"], unique=False)
    op.create_table(
        "osa_notification_pref",
        sa.Column("organization_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(length=64), nullable=False),
        sa.Column("channel", sa.String(length=64), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organization_id", "user_id"],
            ["osa_membership.organization_id", "osa_membership.user_id"],
            name=op.f("fk_osa_notification_pref_organization_id_user_id_osa_membership"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("organization_id", "user_id", "kind", "channel", name=op.f("pk_osa_notification_pref")),
    )
    op.create_table(
        "osa_email",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(length=32), nullable=False),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("created_at", _TIME(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_osa_email")),
    )
    op.create_index(op.f("ix_osa_email_created_at"), "osa_email", ["created_at"], unique=False)

    with op.batch_alter_table("osa_session") as batch:
        batch.alter_column(
            "how", existing_type=sa.String(length=32), type_=sa.String(length=64), existing_nullable=False
        )
        batch.add_column(
            sa.Column("second_factor_by_provider", sa.Boolean(), server_default=sa.false(), nullable=False)
        )
        batch.alter_column("reauthenticated_at", existing_type=_TIME(), nullable=True)
    with op.batch_alter_table("osa_user") as batch:
        batch.alter_column(
            "last_sign_in_how", existing_type=sa.String(length=32), type_=sa.String(length=64), existing_nullable=True
        )


def downgrade() -> None:
    # A wider `how` (`oidc:<slug>`) is cut to fit: it only tells how a session began.
    op.execute(sa.text("UPDATE osa_user SET last_sign_in_how = substr(last_sign_in_how, 1, 32)"))
    op.execute(sa.text("UPDATE osa_session SET how = substr(how, 1, 32)"))
    with op.batch_alter_table("osa_user") as batch:
        batch.alter_column(
            "last_sign_in_how", existing_type=sa.String(length=64), type_=sa.String(length=32), existing_nullable=True
        )
    # A session whose provider didn't say when the person signed in there counts as confirmed when it began.
    op.execute(sa.text("UPDATE osa_session SET reauthenticated_at = created_at WHERE reauthenticated_at IS NULL"))
    with op.batch_alter_table("osa_session") as batch:
        batch.alter_column("reauthenticated_at", existing_type=_TIME(), nullable=False)
        batch.drop_column("second_factor_by_provider")
        batch.alter_column(
            "how", existing_type=sa.String(length=64), type_=sa.String(length=32), existing_nullable=False
        )
    op.drop_index(op.f("ix_osa_email_created_at"), table_name="osa_email")
    op.drop_table("osa_email")
    op.drop_table("osa_notification_pref")
    op.drop_index(op.f("ix_osa_identity_user_id"), table_name="osa_identity")
    op.drop_table("osa_identity")
    op.drop_table("osa_oidc_provider")
