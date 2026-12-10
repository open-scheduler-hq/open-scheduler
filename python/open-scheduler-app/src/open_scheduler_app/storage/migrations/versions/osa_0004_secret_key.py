"""The secret key's fingerprint moves to the library's `os_secret_key` (M9 spec §2.5; part A plan decision 4): the
library seals and checks secrets now. The `secret_key` setting's value is copied there and the setting deleted; a
downgrade puts it back.

Revision ID: osa_0004
Revises: osa_0003
Create Date: 2026-12-10 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import open_scheduler.storage.types

revision: str = "osa_0004"
down_revision: str | None = "osa_0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_SETTING = sa.table(
    "osa_setting", sa.column("key", sa.String()), sa.column("value", open_scheduler.storage.types.JSONType)
)
_KEY = sa.table("os_secret_key", sa.column("id", sa.Integer()), sa.column("fingerprint", sa.String()))


def upgrade() -> None:
    connection = op.get_bind()
    stored = connection.scalar(sa.select(_SETTING.c.value).where(_SETTING.c.key == "secret_key"))
    if isinstance(stored, str):
        done = connection.execute(sa.update(_KEY).where(_KEY.c.id == 1).values(fingerprint=stored))
        if done.rowcount == 0:
            connection.execute(sa.insert(_KEY).values(id=1, fingerprint=stored))
    connection.execute(sa.delete(_SETTING).where(_SETTING.c.key == "secret_key"))


def downgrade() -> None:
    connection = op.get_bind()
    fingerprint = connection.scalar(sa.select(_KEY.c.fingerprint).where(_KEY.c.id == 1))
    connection.execute(sa.insert(_SETTING).values(key="secret_key", value=fingerprint if fingerprint else sa.null()))
