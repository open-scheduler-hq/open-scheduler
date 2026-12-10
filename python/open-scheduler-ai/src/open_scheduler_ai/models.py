"""The plugin's tables (M9 spec §2.1; part A plan decisions 6 and 7).

- `osp_ai_instance`: the instance's settings, one row (`INSTANCE_ID`), of no tenant: a `SystemTable`, read and written
  outside the tenant filter, by the instance's admin only.
- `osp_ai_setting`: an organization's settings, one row per tenant, under the tenant filter.
- `osp_ai_throttle`, `osp_ai_usage`: counters, one row per tenant and key, written with an upsert in transactions of
  their own (so a failed call is still counted); every statement names the tenant.

Keys are sealed (`key_sealed`) with the host's secret key, bound to their row."""

import uuid
from datetime import date, datetime
from typing import Final

from sqlalchemy import BigInteger, Boolean, Date, Integer, String, Text, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from open_scheduler.plugins import EncryptedColumn
from open_scheduler.storage import Base, Record, SystemTable
from open_scheduler.storage.types import JSONType, UTCDateTime

__all__ = [
    "INSTANCE_ID",
    "INSTANCE_KEY",
    "SETTING_KEY",
    "AiInstance",
    "AiSetting",
    "AiThrottle",
    "AiUsage",
]

INSTANCE_ID: Final = uuid.UUID(int=0)
INSTANCE_KEY: Final = EncryptedColumn("osp_ai_instance", "key_sealed")
SETTING_KEY: Final = EncryptedColumn("osp_ai_setting", "key_sealed")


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


class AiThrottle(SystemTable, Base):
    """Requests a person made of a feature in a window of ten minutes."""

    __tablename__ = "osp_ai_throttle"

    tenant_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(255), primary_key=True)
    feature: Mapped[str] = mapped_column(String(16), primary_key=True)
    window_start: Mapped[datetime] = mapped_column(UTCDateTime, primary_key=True)
    count: Mapped[int] = mapped_column(Integer, default=0)


class AiUsage(SystemTable, Base):
    """An organization's use of a feature on a day (UTC): requests, tokens as the provider reported them, errors."""

    __tablename__ = "osp_ai_usage"

    tenant_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    feature: Mapped[str] = mapped_column(String(16), primary_key=True)
    requests: Mapped[int] = mapped_column(BigInteger, default=0)
    input_tokens: Mapped[int] = mapped_column(BigInteger, default=0)
    output_tokens: Mapped[int] = mapped_column(BigInteger, default=0)
    errors: Mapped[int] = mapped_column(BigInteger, default=0)
