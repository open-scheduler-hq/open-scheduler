"""A provider's email domains: the only domains whose addresses it's trusted for (docs/self-hosting.md).

Revision ID: osa_0008
Revises: osa_0007
Create Date: 2026-12-22 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "osa_0008"
down_revision: str | None = "osa_0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    with op.batch_alter_table("osa_oidc_provider") as batch:
        batch.add_column(sa.Column("email_domains", _JSON, server_default=sa.text("'[]'"), nullable=False))


def downgrade() -> None:
    with op.batch_alter_table("osa_oidc_provider") as batch:
        batch.drop_column("email_domains")
