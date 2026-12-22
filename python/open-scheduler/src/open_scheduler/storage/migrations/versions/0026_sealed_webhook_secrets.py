"""Webhook secrets sealed with the host's key (M9 spec §2.5): `os_webhook.secret` becomes text, wide enough for a sealed
value. The secrets kept stay as they are: a migration has no key, so a process with one seals them
(`service.webhooks.seal_kept_secrets`, at its worker's start). Downgrading narrows the column back while every secret is
one kept as it was shown; with a sealed one it refuses and changes nothing, since a sealed value doesn't fit the older
column and an older version can't open it.

Revision ID: 0026
Revises: 0025
Create Date: 2026-12-22 19:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0026"
down_revision: str | None = "0025"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PLAIN = "whsec_"  # how a secret kept as it was shown starts


def upgrade() -> None:
    with op.batch_alter_table("os_webhook") as batch:
        batch.alter_column("secret", type_=sa.Text(), existing_type=sa.String(64), existing_nullable=False)


def downgrade() -> None:
    webhooks = sa.table("os_webhook", sa.column("secret", sa.Text()))
    sealed = op.get_bind().scalar(
        sa.select(sa.func.count()).select_from(webhooks).where(sa.not_(webhooks.c.secret.startswith(_PLAIN)))
    )
    if sealed:
        raise RuntimeError(
            f"{sealed} webhook secrets are sealed with the host's key and don't fit the older column: delete those "
            "webhooks, or upgrade again"
        )
    with op.batch_alter_table("os_webhook") as batch:
        batch.alter_column("secret", type_=sa.String(64), existing_type=sa.Text(), existing_nullable=False)
