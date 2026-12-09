"""Quotas over time (M8 spec §4): the job's `key` (a periodic schedule's slot, unique, so it's queued once); a
quota's `carry_over` and `pro_rate` (null), `weight` (`time`) and `balances` (`everyone`); an allowance row's
`pro_rate`, false for the rows that exist (entered as final amounts) and true for new ones; a grant's `carried_from`
(null), unique per quota and subject. Downgrading drops them.

Revision ID: 0015
Revises: 0014
Create Date: 2026-12-09 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0015"
down_revision: str | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CARRIED = "uq_os_quota_grant_tenant_id_quota_id_subject_carried_from"


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    with op.batch_alter_table("os_job") as batch:
        batch.add_column(sa.Column("key", sa.String(length=200), nullable=True))
    op.create_index("ix_os_job_key", "os_job", ["key"], unique=True)
    with op.batch_alter_table("os_quota") as batch:
        batch.add_column(sa.Column("carry_over", _json(), nullable=True))
        batch.add_column(sa.Column("pro_rate", _json(), nullable=True))
        batch.add_column(sa.Column("weight", sa.String(length=16), server_default="time", nullable=False))
        batch.add_column(sa.Column("balances", sa.String(length=16), server_default="everyone", nullable=False))
        batch.create_check_constraint(op.f("ck_os_quota_weight"), "weight IN ('time', 'share')")
        batch.create_check_constraint(op.f("ck_os_quota_balances"), "balances IN ('everyone', 'own')")
    with op.batch_alter_table("os_quota_allowance") as batch:
        batch.add_column(sa.Column("pro_rate", sa.Boolean(), server_default=sa.true(), nullable=False))
    op.execute(sa.text("UPDATE os_quota_allowance SET pro_rate = :no").bindparams(no=False))
    with op.batch_alter_table("os_quota_grant") as batch:
        batch.add_column(sa.Column("carried_from", sa.Date(), nullable=True))
        batch.create_unique_constraint(op.f(_CARRIED), ["tenant_id", "quota_id", "subject", "carried_from"])


def downgrade() -> None:
    with op.batch_alter_table("os_quota_grant") as batch:
        batch.drop_constraint(op.f(_CARRIED), type_="unique")
        batch.drop_column("carried_from")
    with op.batch_alter_table("os_quota_allowance") as batch:
        batch.drop_column("pro_rate")
    with op.batch_alter_table("os_quota") as batch:
        batch.drop_constraint(op.f("ck_os_quota_balances"), type_="check")
        batch.drop_constraint(op.f("ck_os_quota_weight"), type_="check")
        batch.drop_column("balances")
        batch.drop_column("weight")
        batch.drop_column("pro_rate")
        batch.drop_column("carry_over")
    op.drop_index("ix_os_job_key", table_name="os_job")
    with op.batch_alter_table("os_job") as batch:
        batch.drop_column("key")
