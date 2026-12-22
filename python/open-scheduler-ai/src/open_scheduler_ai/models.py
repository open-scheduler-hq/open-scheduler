"""The plugin's tables (M9 spec §2.1).

- `osp_ai_instance`: the instance's settings, one row (`INSTANCE_ID`), of no tenant: a `SystemTable`, read and written
  outside the tenant filter, by the instance's admin only.
- `osp_ai_setting`: an organization's settings, one row per tenant, under the tenant filter.
- `osp_ai_setup`: an AI workspace setup (M9 spec §3, §2.8): the person's description and the turns' answers, under the
  tenant filter, one queued or running per tenant; pruned a day after it ends.
- `osp_ai_proposal`: what an assistant proposed over MCP (M9 spec §5.4), the person's own,
  under the tenant filter; gone after seven days.
- `osp_ai_throttle`, `osp_ai_usage`: counters, one row per tenant and key, written with an upsert in transactions of
  their own (so a failed call is still counted); every statement names the tenant.

Keys are sealed (`key_sealed`) with the host's secret key, bound to their row."""

import uuid
from datetime import date, datetime
from typing import Any, Final

from sqlalchemy import BigInteger, Boolean, Date, Index, Integer, String, Text, UniqueConstraint, Uuid, false, text
from sqlalchemy.orm import Mapped, mapped_column

from open_scheduler.plugins import EncryptedColumn
from open_scheduler.storage import Base, Record, SystemTable
from open_scheduler.storage.types import JSONType, UTCDateTime

__all__ = [
    "INSTANCE_ID",
    "INSTANCE_KEY",
    "RUNNING_SQL",
    "SETTING_KEY",
    "AiInstance",
    "AiProposal",
    "AiSetting",
    "AiSetup",
    "AiThrottle",
    "AiUsage",
]

INSTANCE_ID: Final = uuid.UUID(int=0)
INSTANCE_KEY: Final = EncryptedColumn("osp_ai_instance", "key_sealed")
SETTING_KEY: Final = EncryptedColumn("osp_ai_setting", "key_sealed")
RUNNING_SQL: Final = "state IN ('queued', 'writing', 'checking', 'repairing')"
"""A setup that is queued or running (`setup.turns.RUNNING`)."""


class AiInstance(SystemTable, Base):
    """The instance's settings; each None leaves the environment's, or the default."""

    __tablename__ = "osp_ai_instance"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    provider: Mapped[str | None] = mapped_column(String(32), nullable=True)
    model: Mapped[str | None] = mapped_column(String(200), nullable=True)
    base_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    key_sealed: Mapped[str | None] = mapped_column(Text, nullable=True)
    allowed_base_urls: Mapped[list[str] | None] = mapped_column(JSONType, nullable=True)
    features: Mapped[list[str] | None] = mapped_column(JSONType, nullable=True)
    share: Mapped[str | None] = mapped_column(String(8), nullable=True)
    ceiling: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    throttle_booking: Mapped[int | None] = mapped_column(Integer, nullable=True)
    throttle_setup: Mapped[int | None] = mapped_column(Integer, nullable=True)
    fallback: Mapped[bool] = mapped_column(Boolean, default=False)
    updated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(255), nullable=True)


class AiSetting(Record, Base):
    """An organization's settings. `mode`: `instance` (the instance's provider), `own` (its own key) or `off`; None
    follows the instance's sharing."""

    __tablename__ = "osp_ai_setting"
    __table_args__ = (UniqueConstraint("tenant_id", name="uq_osp_ai_setting_tenant_id"),)

    mode: Mapped[str | None] = mapped_column(String(8), nullable=True)
    provider: Mapped[str | None] = mapped_column(String(32), nullable=True)
    model: Mapped[str | None] = mapped_column(String(200), nullable=True)
    base_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    key_sealed: Mapped[str | None] = mapped_column(Text, nullable=True)
    setup_on: Mapped[bool] = mapped_column(Boolean, default=True)
    booking_on: Mapped[bool] = mapped_column(Boolean, default=True)
    private_types: Mapped[bool] = mapped_column(Boolean, default=False)
    mcp: Mapped[bool] = mapped_column(Boolean, default=False)
    ceiling: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(255), nullable=True)


class AiSetup(Record, Base):
    """One AI workspace setup: whose (`user_id`, `groups`, as the request gave them: the dry runs ask as them), what
    they described, and where its turns are. `state`: queued, writing, checking, repairing, done or failed; `turn`:
    1 to 3. `history`: each failed turn's answer (None when it wasn't JSON) and its errors. `template`, `summary` and
    `warnings` once done; `errors` once failed. `created_at` and `finished_at` by the scheduler's clock."""

    __tablename__ = "osp_ai_setup"
    __table_args__ = (
        Index("ix_osp_ai_setup_tenant_id_created_at", "tenant_id", "created_at"),
        # One queued or running setup per organization (a setup's turns run earliest first, two at once in the whole
        # instance: one organization's backlog held everyone else's back).
        Index(
            "uq_osp_ai_setup_tenant_id_running",
            "tenant_id",
            unique=True,
            sqlite_where=text(RUNNING_SQL),
            postgresql_where=text(RUNNING_SQL),
        ),
    )

    user_id: Mapped[str] = mapped_column(String(255))
    groups: Mapped[list[str]] = mapped_column(JSONType, default=list)
    description: Mapped[str] = mapped_column(Text)
    locale: Mapped[str] = mapped_column(String(35))
    samples: Mapped[bool] = mapped_column(Boolean, default=False)
    state: Mapped[str] = mapped_column(String(16), default="queued")
    turn: Mapped[int] = mapped_column(Integer, default=1)
    history: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, default=list)
    template: Mapped[dict[str, Any] | None] = mapped_column(JSONType, nullable=True)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    warnings: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONType, nullable=True)
    errors: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONType, nullable=True)
    input_tokens: Mapped[int] = mapped_column(BigInteger, default=0)
    output_tokens: Mapped[int] = mapped_column(BigInteger, default=0)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class AiProposal(Record, Base):
    """A booking or a cancellation an assistant proposed for a person (`user_id`), which only they can open, save or
    discard. `kind`: `booking` (`draft`: the draft, its instants in UTC, with `labels`) or `cancel` (`draft`:
    `{booking_id}`). `check`: the check when it was proposed; reads run it again. Gone at `expires_at`."""

    __tablename__ = "osp_ai_proposal"
    __table_args__ = (Index("ix_osp_ai_proposal_tenant_id_user_id_created_at", "tenant_id", "user_id", "created_at"),)

    user_id: Mapped[str] = mapped_column(String(255))
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    kind: Mapped[str] = mapped_column(String(8))
    draft: Mapped[dict[str, Any]] = mapped_column(JSONType)
    check: Mapped[dict[str, Any] | None] = mapped_column(JSONType, nullable=True)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)


class AiThrottle(SystemTable, Base):
    """Requests a person made of a feature in a window of ten minutes."""

    __tablename__ = "osp_ai_throttle"

    tenant_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(255), primary_key=True)
    feature: Mapped[str] = mapped_column(String(16), primary_key=True)
    window_start: Mapped[datetime] = mapped_column(UTCDateTime, primary_key=True)
    count: Mapped[int] = mapped_column(Integer, default=0)


class AiUsage(SystemTable, Base):
    """An organization's use of a feature on a day (UTC) on one key: requests, tokens as the provider reported them,
    errors. `own_key`: on the organization's own key, which the instance neither caps nor sees (CLAUDE.md §5)."""

    __tablename__ = "osp_ai_usage"

    tenant_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    feature: Mapped[str] = mapped_column(String(16), primary_key=True)
    own_key: Mapped[bool] = mapped_column(Boolean, primary_key=True, default=False, server_default=false())
    requests: Mapped[int] = mapped_column(BigInteger, default=0)
    input_tokens: Mapped[int] = mapped_column(BigInteger, default=0)
    output_tokens: Mapped[int] = mapped_column(BigInteger, default=0)
    errors: Mapped[int] = mapped_column(BigInteger, default=0)
