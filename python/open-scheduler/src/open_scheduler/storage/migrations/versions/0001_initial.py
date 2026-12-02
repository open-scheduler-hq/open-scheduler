"""Initial schema: workspaces, resource types, resources, workspace trees, booking types, bookings.

Revision ID: 0001
Revises:
Create Date: 2026-12-02 14:39:34.778287
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import open_scheduler.storage.types

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "os_resource_type",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("capacity_unit", sa.String(length=20), nullable=False),
        sa.Column("default_capacity", open_scheduler.storage.types.DecimalType(), nullable=False),
        sa.Column("field_defs", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("metadata", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False),
        sa.Column("external_id", sa.String(length=255), nullable=True),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("updated_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_resource_type")),
        sa.UniqueConstraint("tenant_id", "external_id", name=op.f("uq_os_resource_type_tenant_id_external_id")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_resource_type_tenant_id_id")),
    )
    op.create_table(
        "os_workspace",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("metadata", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False),
        sa.Column("external_id", sa.String(length=255), nullable=True),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("updated_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_workspace")),
        sa.UniqueConstraint("tenant_id", "external_id", name=op.f("uq_os_workspace_tenant_id_external_id")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_workspace_tenant_id_id")),
    )
    op.create_table(
        "os_booking_type",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("color", sa.String(length=7), nullable=False),
        sa.Column("field_defs", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False),
        sa.Column("blocks", sa.String(length=16), nullable=False),
        sa.Column("default_amount", open_scheduler.storage.types.DecimalType(), nullable=True),
        sa.Column("on_conflict", sa.String(length=16), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("metadata", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False),
        sa.Column("external_id", sa.String(length=255), nullable=True),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("updated_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.CheckConstraint("blocks IN ('everywhere', 'shared', 'workspace')", name=op.f("ck_os_booking_type_blocks")),
        sa.CheckConstraint("on_conflict IN ('reject', 'warn')", name=op.f("ck_os_booking_type_on_conflict")),
        sa.ForeignKeyConstraint(
            ["tenant_id", "workspace_id"],
            ["os_workspace.tenant_id", "os_workspace.id"],
            name=op.f("fk_os_booking_type_tenant_id_workspace_id_os_workspace"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_booking_type")),
        sa.UniqueConstraint("tenant_id", "external_id", name=op.f("uq_os_booking_type_tenant_id_external_id")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_booking_type_tenant_id_id")),
    )
    op.create_index("ix_os_booking_type_workspace", "os_booking_type", ["tenant_id", "workspace_id"], unique=False)

    op.create_table(
        "os_resource",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("resource_type_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("capacity", open_scheduler.storage.types.DecimalType(), nullable=False),
        sa.Column("fields", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("metadata", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False),
        sa.Column("external_id", sa.String(length=255), nullable=True),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("updated_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id", "resource_type_id"],
            ["os_resource_type.tenant_id", "os_resource_type.id"],
            name=op.f("fk_os_resource_tenant_id_resource_type_id_os_resource_type"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_resource")),
        sa.UniqueConstraint("tenant_id", "external_id", name=op.f("uq_os_resource_tenant_id_external_id")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_resource_tenant_id_id")),
    )
    op.create_index("ix_os_resource_type", "os_resource", ["tenant_id", "resource_type_id"], unique=False)

    op.create_table(
        "os_booking",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("booking_type_id", sa.Uuid(), nullable=False),
        sa.Column("start_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("end_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("fields", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False),
        sa.Column("created_by", sa.String(length=255), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("metadata", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False),
        sa.Column("external_id", sa.String(length=255), nullable=True),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("updated_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.CheckConstraint("end_at > start_at", name=op.f("ck_os_booking_time_range")),
        sa.ForeignKeyConstraint(
            ["tenant_id", "booking_type_id"],
            ["os_booking_type.tenant_id", "os_booking_type.id"],
            name=op.f("fk_os_booking_tenant_id_booking_type_id_os_booking_type"),
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "workspace_id"],
            ["os_workspace.tenant_id", "os_workspace.id"],
            name=op.f("fk_os_booking_tenant_id_workspace_id_os_workspace"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_booking")),
        sa.UniqueConstraint("tenant_id", "external_id", name=op.f("uq_os_booking_tenant_id_external_id")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_booking_tenant_id_id")),
    )
    op.create_index("ix_os_booking_end", "os_booking", ["tenant_id", "end_at"], unique=False)
    op.create_index("ix_os_booking_type", "os_booking", ["tenant_id", "booking_type_id"], unique=False)
    op.create_index(
        "ix_os_booking_workspace_start", "os_booking", ["tenant_id", "workspace_id", "start_at"], unique=False
    )

    op.create_table(
        "os_workspace_node",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("parent_id", sa.Uuid(), nullable=True),
        sa.Column("resource_id", sa.Uuid(), nullable=True),
        sa.Column("label", sa.String(length=200), nullable=True),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("updated_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.CheckConstraint(
            "(resource_id IS NULL) <> (label IS NULL)", name=op.f("ck_os_workspace_node_resource_or_label")
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "parent_id"],
            ["os_workspace_node.tenant_id", "os_workspace_node.id"],
            name=op.f("fk_os_workspace_node_tenant_id_parent_id_os_workspace_node"),
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "resource_id"],
            ["os_resource.tenant_id", "os_resource.id"],
            name=op.f("fk_os_workspace_node_tenant_id_resource_id_os_resource"),
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "workspace_id"],
            ["os_workspace.tenant_id", "os_workspace.id"],
            name=op.f("fk_os_workspace_node_tenant_id_workspace_id_os_workspace"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_workspace_node")),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_workspace_node_tenant_id_id")),
        sa.UniqueConstraint(
            "tenant_id",
            "workspace_id",
            "resource_id",
            name=op.f("uq_os_workspace_node_tenant_id_workspace_id_resource_id"),
        ),
    )
    op.create_index(
        "ix_os_workspace_node_parent",
        "os_workspace_node",
        ["tenant_id", "workspace_id", "parent_id", "position"],
        unique=False,
    )
    op.create_index("ix_os_workspace_node_resource", "os_workspace_node", ["tenant_id", "resource_id"], unique=False)

    op.create_table(
        "os_booking_resource",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("booking_id", sa.Uuid(), nullable=False),
        sa.Column("resource_id", sa.Uuid(), nullable=False),
        sa.Column("amount", open_scheduler.storage.types.DecimalType(), nullable=True),
        sa.Column("created_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.Column("updated_at", open_scheduler.storage.types.UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id", "booking_id"],
            ["os_booking.tenant_id", "os_booking.id"],
            name=op.f("fk_os_booking_resource_tenant_id_booking_id_os_booking"),
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "resource_id"],
            ["os_resource.tenant_id", "os_resource.id"],
            name=op.f("fk_os_booking_resource_tenant_id_resource_id_os_resource"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_os_booking_resource")),
        sa.UniqueConstraint(
            "tenant_id",
            "booking_id",
            "resource_id",
            name=op.f("uq_os_booking_resource_tenant_id_booking_id_resource_id"),
        ),
        sa.UniqueConstraint("tenant_id", "id", name=op.f("uq_os_booking_resource_tenant_id_id")),
    )
    op.create_index(
        "ix_os_booking_resource_resource", "os_booking_resource", ["tenant_id", "resource_id"], unique=False
    )


def downgrade() -> None:
    op.drop_index("ix_os_booking_resource_resource", table_name="os_booking_resource")

    op.drop_table("os_booking_resource")
    op.drop_index("ix_os_workspace_node_resource", table_name="os_workspace_node")
    op.drop_index("ix_os_workspace_node_parent", table_name="os_workspace_node")

    op.drop_table("os_workspace_node")
    op.drop_index("ix_os_booking_workspace_start", table_name="os_booking")
    op.drop_index("ix_os_booking_type", table_name="os_booking")
    op.drop_index("ix_os_booking_end", table_name="os_booking")

    op.drop_table("os_booking")
    op.drop_index("ix_os_resource_type", table_name="os_resource")

    op.drop_table("os_resource")
    op.drop_index("ix_os_booking_type_workspace", table_name="os_booking_type")

    op.drop_table("os_booking_type")
    op.drop_table("os_workspace")
    op.drop_table("os_resource_type")
