"""The app's tables (M7 spec §4.4; part C plan, decision 5): their own `osa_` prefix, metadata and migration history,
next to the library's in one database. The library's tenant filter doesn't cover them: queries name the organization
themselves. Each part adds the columns it uses in a migration of its own."""

import uuid
from datetime import datetime
from typing import Any, Final

from sqlalchemy import Boolean, ForeignKey, Integer, MetaData, String, UniqueConstraint, Uuid
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from open_scheduler.ids import uuid7
from open_scheduler.storage import JSONType, UTCDateTime

__all__ = [
    "SEED_SETTINGS",
    "Base",
    "GroupMemberRow",
    "GroupRow",
    "InvitationRow",
    "MembershipRow",
    "OneTimeCodeRow",
    "OrganizationRow",
    "SessionRow",
    "SettingRow",
    "ThrottleRow",
    "UserRow",
]

NAMING_CONVENTION: Final = {
    "pk": "pk_%(table_name)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
    "ix": "ix_%(table_name)s_%(column_0_N_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_N_name)s_%(referred_table_name)s",
}
EMAIL: Final = 320  # RFC 5321's longest path
HASH: Final = 64  # SHA-256, hex

# The rows of `osa_setting` the migration inserts, so the rows the app locks always exist (decision 13).
SEED_SETTINGS: Final[dict[str, Any]] = {"setup": {"step": "none"}, "secret_key": None}


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMING_CONVENTION)


def _id() -> Mapped[uuid.UUID]:
    return mapped_column(Uuid, primary_key=True, default=uuid7)


class UserRow(Base):
    """An account of the installation, possibly in several organizations. `email` as given; `email_key` (NFC, then
    casefolded) compares it."""

    __tablename__ = "osa_user"

    id: Mapped[uuid.UUID] = _id()
    email: Mapped[str] = mapped_column(String(EMAIL))
    email_key: Mapped[str] = mapped_column(String(EMAIL), unique=True)
    email_verified_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    display_name: Mapped[str] = mapped_column(String(100))
    locale: Mapped[str | None] = mapped_column(String(35))
    time_zone: Mapped[str | None] = mapped_column(String(64))
    password_hash: Mapped[str | None] = mapped_column(String(255))
    instance_admin: Mapped[bool] = mapped_column(Boolean, default=False)
    disabled_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    password_changed_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)


class OrganizationRow(Base):
    """A tenant: its id, as text, is the tenant id the hooks give the library."""

    __tablename__ = "osa_organization"

    id: Mapped[uuid.UUID] = _id()
    name: Mapped[str] = mapped_column(String(100))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)


class MembershipRow(Base):
    __tablename__ = "osa_membership"

    organization_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("osa_organization.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("osa_user.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    joined_at: Mapped[datetime] = mapped_column(UTCDateTime)


class GroupRow(Base):
    """A group of an organization's members; role assignments name it by id (M3 §3.2)."""

    __tablename__ = "osa_group"
    __table_args__ = (UniqueConstraint("organization_id", "name"),)

    id: Mapped[uuid.UUID] = _id()
    organization_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("osa_organization.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(100))
    description: Mapped[str] = mapped_column(String(500), default="")
    source: Mapped[str] = mapped_column(String(64), default="manual")  # `manual`, or the provider that syncs it
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)


class GroupMemberRow(Base):
    __tablename__ = "osa_group_member"

    group_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("osa_group.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("osa_user.id", ondelete="CASCADE"), primary_key=True, index=True
    )


class SessionRow(Base):
    """A browser's session (decision 6). Made only by `sessions.start_session`. The cookie's value is stored as its
    SHA-256 hash; the CSRF token as given, since it's no credential alone and the web app reads it back."""

    __tablename__ = "osa_session"

    id: Mapped[uuid.UUID] = _id()
    id_hash: Mapped[str] = mapped_column(String(HASH), unique=True)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("osa_user.id", ondelete="CASCADE"), index=True)
    organization_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("osa_organization.id", ondelete="SET NULL")
    )
    how: Mapped[str] = mapped_column(String(32))  # password, setup, reset, invitation, …
    csrf_token: Mapped[str] = mapped_column(String(64))
    address: Mapped[str] = mapped_column(String(64))
    user_agent: Mapped[str] = mapped_column(String(256))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)
    last_seen_at: Mapped[datetime] = mapped_column(UTCDateTime)
    ends_at: Mapped[datetime] = mapped_column(UTCDateTime)  # the absolute end; the idle end is last_seen_at's

    def __repr__(self) -> str:
        return f"SessionRow(id={self.id}, user_id={self.user_id})"


class OneTimeCodeRow(Base):
    """A code sent by email or kept for a step (decision 11), stored as its SHA-256 hash."""

    __tablename__ = "osa_one_time_code"

    id: Mapped[uuid.UUID] = _id()
    kind: Mapped[str] = mapped_column(String(32))
    code_hash: Mapped[str] = mapped_column(String(HASH), unique=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("osa_user.id", ondelete="CASCADE"), index=True)
    email: Mapped[str | None] = mapped_column(String(EMAIL))  # the address it was sent to
    organization_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("osa_organization.id", ondelete="CASCADE")
    )
    data: Mapped[Any | None] = mapped_column(JSONType)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)
    ends_at: Mapped[datetime] = mapped_column(UTCDateTime)
    used_at: Mapped[datetime | None] = mapped_column(UTCDateTime)

    def __repr__(self) -> str:
        return f"OneTimeCodeRow(id={self.id}, kind={self.kind!r})"


class InvitationRow(Base):
    __tablename__ = "osa_invitation"

    id: Mapped[uuid.UUID] = _id()
    organization_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("osa_organization.id", ondelete="CASCADE"), index=True
    )
    email: Mapped[str] = mapped_column(String(EMAIL))
    email_key: Mapped[str] = mapped_column(String(EMAIL))
    invited_by: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("osa_user.id", ondelete="SET NULL"))
    groups: Mapped[list[str]] = mapped_column(JSONType, default=list)
    roles: Mapped[list[Any]] = mapped_column(JSONType, default=list)
    code_hash: Mapped[str | None] = mapped_column(String(HASH))  # its current code's
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)
    ends_at: Mapped[datetime] = mapped_column(UTCDateTime)
    accepted_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class ThrottleRow(Base):
    """One throttling key's count (decision 9), by the key's SHA-256 hash."""

    __tablename__ = "osa_throttle"

    key_hash: Mapped[str] = mapped_column(String(HASH), primary_key=True)
    window_start: Mapped[datetime] = mapped_column(UTCDateTime)
    failures: Mapped[int] = mapped_column(Integer)
    blocked_until: Mapped[datetime | None] = mapped_column(UTCDateTime)
    succeeded_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class SettingRow(Base):
    """The installation's settings, one JSON value per key: the secret key's fingerprint, the setup's state, …"""

    __tablename__ = "osa_setting"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[Any | None] = mapped_column(JSONType)
