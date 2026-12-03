"""Who and permissions (M3 part A): roles and role assignments, the user a resource is, and who each booking and
series is for.

Every stored booking and series is booked for its creator, which is whom quotas `per: user` counted until now.
Downgrading drops the roles, the assignments and the new columns.

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-03 06:00:00.000000
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import open_scheduler.storage.types

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TENANT_WIDE = "workspace_id IS NULL"


def _json() -> sa.JSON:
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def _record_columns() -> tuple[list[sa.Column[Any]], list[sa.Column[Any]]]:
    """The columns every table starts and ends with."""
    first = [sa.Column("id", sa.Uuid(), nullable=False), sa.Column("tenant_id", sa.String(length=64), nullable=False)]
    last = [
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("updated_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
    ]
    return first, last


def _keys(table: str) -> list[sa.Constraint]:
    return [
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{table}")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f(f"uq_{table}_tenant_id_id")),
    ]


def _tenant_fk(table: str, column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=op.f(f"fk_{table}_tenant_id_{column}_{target}"),
    )


def upgrade() -> None:
    first, last = _record_columns()
    op.create_table(
        "os_role",
        *first,
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("permissions", _json(), nullable=False),
        sa.Column("preset", sa.String(length=32), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("metadata", _json(), nullable=False),
        sa.Column("external_id", sa.String(length=255), nullable=True),
        *last,
        *_keys("os_role"),
        sa.UniqueConstraint("tenant_id", "external_id", name=op.f("uq_os_role_tenant_id_external_id")),
        sa.UniqueConstraint("tenant_id", "name", name=op.f("uq_os_role_tenant_id_name")),
        sa.UniqueConstraint("tenant_id", "preset", name=op.f("uq_os_role_tenant_id_preset")),
    )

    first, last = _record_columns()
    op.create_table(
        "os_role_assignment",
        *first,
        sa.Column("role_id", sa.Uuid(), nullable=False),
        sa.Column("principal_kind", sa.String(length=16), nullable=False),
        sa.Column("principal_id", sa.String(length=255), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=True),
        *last,
        sa.CheckConstraint(
            "principal_kind IN ('user', 'group', 'everyone')", name=op.f("ck_os_role_assignment_principal_kind")
        ),
        sa.CheckConstraint(
            "(principal_kind = 'everyone') = (principal_id = '')", name=op.f("ck_os_role_assignment_principal_id")
        ),
        _tenant_fk("os_role_assignment", "role_id", "os_role"),
        _tenant_fk("os_role_assignment", "workspace_id", "os_workspace"),
        *_keys("os_role_assignment"),
        sa.UniqueConstraint(
            "tenant_id",
            "role_id",
            "principal_kind",
            "principal_id",
            "workspace_id",
            name=op.f("uq_os_role_assignment_tenant_id_role_id_principal_kind_principal_id_workspace_id"),
        ),
    )
    op.create_index(
        "uq_os_role_assignment_tenant_wide",
        "os_role_assignment",
        ["tenant_id", "role_id", "principal_kind", "principal_id"],
        unique=True,
        sqlite_where=sa.text(TENANT_WIDE),
        postgresql_where=sa.text(TENANT_WIDE),
    )
    op.create_index(
        "ix_os_role_assignment_principal", "os_role_assignment", ["tenant_id", "principal_kind", "principal_id"]
    )
    op.create_index("ix_os_role_assignment_workspace", "os_role_assignment", ["tenant_id", "workspace_id"])
    op.create_index("ix_os_role_assignment_role", "os_role_assignment", ["tenant_id", "role_id"])

    # SQLite rebuilds the tables to add a unique constraint (batch mode); `migrate()` turns its foreign keys off while
    # it runs.
    with op.batch_alter_table("os_resource") as batch:
        batch.add_column(sa.Column("user_id", sa.String(length=255), nullable=True))
        batch.create_unique_constraint(op.f("uq_os_resource_tenant_id_user_id"), ["tenant_id", "user_id"])
    op.add_column("os_booking", sa.Column("booked_for", sa.String(length=255), nullable=True))
    op.add_column("os_booking_series", sa.Column("booked_for", sa.String(length=255), nullable=True))
    op.execute("UPDATE os_booking SET booked_for = created_by")
    op.execute("UPDATE os_booking_series SET booked_for = created_by")
    op.create_index("ix_os_booking_booked_for", "os_booking", ["tenant_id", "booked_for"])


def downgrade() -> None:
    op.drop_index("ix_os_booking_booked_for", table_name="os_booking")
    with op.batch_alter_table("os_booking_series") as batch:
        batch.drop_column("booked_for")
    with op.batch_alter_table("os_booking") as batch:
        batch.drop_column("booked_for")
    with op.batch_alter_table("os_resource") as batch:
        batch.drop_constraint(op.f("uq_os_resource_tenant_id_user_id"), type_="unique")
        batch.drop_column("user_id")

    op.drop_index("ix_os_role_assignment_role", table_name="os_role_assignment")
    op.drop_index("ix_os_role_assignment_workspace", table_name="os_role_assignment")
    op.drop_index("ix_os_role_assignment_principal", table_name="os_role_assignment")
    op.drop_index("uq_os_role_assignment_tenant_wide", table_name="os_role_assignment")
    op.drop_table("os_role_assignment")
    op.drop_table("os_role")
