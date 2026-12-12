"""Capacity units by language: a resource type's `capacity_unit_texts` (`{}`: `capacity_unit` is the one text for
everyone). The units the library and the template packs gave types, `units` (or `Stück`) and `h/day` (or `Std./Tag`),
get their English and German texts; `capacity_unit` itself stays as it is everywhere. Downgrading drops the column.

Revision ID: 0021
Revises: 0020
Create Date: 2026-12-12 17:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0021"
down_revision: str | None = "0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PIECES = {"en": {"one": "unit", "other": "units"}, "de": {"other": "Stück"}}
_HOURS = {"en": {"other": "h/day"}, "de": {"other": "Std./Tag"}}
KNOWN_UNITS = {"units": _PIECES, "Stück": _PIECES, "h/day": _HOURS, "Std./Tag": _HOURS}


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    with op.batch_alter_table("os_resource_type") as batch:
        batch.add_column(sa.Column("capacity_unit_texts", _json(), server_default="{}", nullable=False))
    types = sa.table(
        "os_resource_type", sa.column("capacity_unit", sa.String()), sa.column("capacity_unit_texts", _json())
    )
    for unit, texts in KNOWN_UNITS.items():
        op.execute(types.update().where(types.c.capacity_unit == unit).values(capacity_unit_texts=texts))


def downgrade() -> None:
    with op.batch_alter_table("os_resource_type") as batch:
        batch.drop_column("capacity_unit_texts")
