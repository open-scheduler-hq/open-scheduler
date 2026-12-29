"""The days a quota counts a booking type on (M2 spec §6.1): `counted_days` holds them for a type that joined or left
the quota as of a day. The quotas kept have none: each counts its types always, as before. Downgrading refuses, and
changes nothing, while a quota has such days: an older version would count the type always when it counts again, and
would show what private bookings used on them to everyone who sees the quota.

Revision ID: 0028
Revises: 0027
Create Date: 2026-12-29 21:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0028"
down_revision: str | None = "0027"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    with op.batch_alter_table("os_quota") as batch:
        batch.add_column(sa.Column("counted_days", _json(), server_default="{}", nullable=False))


def downgrade() -> None:
    quotas = sa.table("os_quota", sa.column("counted_days", _json()))
    dated = sum(1 for days in op.get_bind().scalars(sa.select(quotas.c.counted_days)) if days)
    if dated:
        raise RuntimeError(
            f"{dated} quotas count a booking type from or until a day, which an older version can't. For a type the "
            "quota counts now, take it out and add it again; for another, add it and take it out again: by hand, in "
            "the quota's settings, which know no such days. Or delete the type or the quota"
        )
    with op.batch_alter_table("os_quota") as batch:
        batch.drop_column("counted_days")
