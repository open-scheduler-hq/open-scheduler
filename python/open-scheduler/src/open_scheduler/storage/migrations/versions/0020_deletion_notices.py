"""What a deletion's notice may say was deleted: `os_notice_recipient.deleted`, the type and the dates as its recipient
could see them, since the booking or series is gone when they read it. Notices from before it have none. Downgrading
drops the column.

Revision ID: 0020
Revises: 0019
Create Date: 2026-12-12 17:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from open_scheduler.storage.types import JSONType

revision: str = "0020"
down_revision: str | None = "0019"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("os_notice_recipient") as batch:
        batch.add_column(sa.Column("deleted", JSONType, nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("os_notice_recipient") as batch:
        batch.drop_column("deleted")
