"""Presets catch up (M4 part A): each preset role stores `preset_permissions`, the permissions its preset gave it, so
that `POST /roles/presets` can give it what its preset gained since (the permissions of plugins installed later) and
never a permission the tenant took off.

Existing preset roles get their preset's permissions as M3 shipped them, written out below, also when the tenant
trimmed the role: what the tenant took off stays off. The tenant's own roles get none. Downgrading drops the column.

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-04 09:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_MEMBER = ["workspace.view", "booking.book_own"]
M3_PRESETS: dict[str, list[str]] = {
    "viewer": ["workspace.view"],
    "member": _MEMBER,
    "planner": [*_MEMBER, "booking.book_any"],
    "approver": [*_MEMBER, "booking.approve"],
    "admin": [
        "workspace.view",
        "workspace.admin",
        "booking.book_own",
        "booking.book_any",
        "booking.approve",
        "booking.self_approve",
        "booking.override_rules",
    ],
    "owner": [
        "tenant.admin",
        "workspace.view",
        "workspace.admin",
        "booking.book_own",
        "booking.book_any",
        "booking.approve",
        "booking.self_approve",
        "booking.view_private",
        "booking.override_rules",
    ],
}


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    with op.batch_alter_table("os_role") as batch:
        batch.add_column(sa.Column("preset_permissions", _json(), nullable=True))
    roles = sa.table("os_role", sa.column("preset", sa.String()), sa.column("preset_permissions", _json()))
    for preset, permissions in M3_PRESETS.items():
        op.execute(roles.update().where(roles.c.preset == preset).values(preset_permissions=permissions))


def downgrade() -> None:
    with op.batch_alter_table("os_role") as batch:
        batch.drop_column("preset_permissions")
