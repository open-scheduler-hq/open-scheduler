"""Quotas per group (M8 spec §14.9): a quota's `per` may be `group`, and `group_ids` lists the host's groups such a
quota covers; the quotas kept name none. The balances' subjects are texts already, so a group's id fits every other
table. Downgrading refuses, and changes nothing, while a quota counts per group: an older version can't read it, and
dropping it would lift its limit without a word.

Revision ID: 0027
Revises: 0026
Create Date: 2026-12-29 15:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0027"
down_revision: str | None = "0026"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    with op.batch_alter_table("os_quota") as batch:
        batch.add_column(sa.Column("group_ids", _json(), server_default="[]", nullable=False))
        batch.drop_constraint(op.f("ck_os_quota_per"), type_="check")
        batch.create_check_constraint(op.f("ck_os_quota_per"), "per IN ('resource', 'user', 'group', 'workspace')")


def downgrade() -> None:
    quotas = sa.table("os_quota", sa.column("per", sa.String()))
    grouped = op.get_bind().scalar(sa.select(sa.func.count()).select_from(quotas).where(quotas.c.per == "group"))
    if grouped:
        raise RuntimeError(f"{grouped} quotas count per group, which an older version can't: delete them first")
    with op.batch_alter_table("os_quota") as batch:
        batch.drop_constraint(op.f("ck_os_quota_per"), type_="check")
        batch.create_check_constraint(op.f("ck_os_quota_per"), "per IN ('resource', 'user', 'workspace')")
        batch.drop_column("group_ids")
