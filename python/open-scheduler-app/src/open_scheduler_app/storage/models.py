"""The app's tables (M7 spec §4.4): their own `osa_` prefix, metadata and migration history,
next to the library's in one database. The library's tenant filter doesn't cover them: queries name the organization
themselves. Each part adds the columns it uses in a migration of its own."""

import uuid
from datetime import datetime
from typing import Any, Final

from sqlalchemy import (
    BigInteger,
    Boolean,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    MetaData,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    false,
    text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from open_scheduler.ids import uuid7
from open_scheduler.storage import JSONType, UTCDateTime

__all__ = [
    "SEED_SETTINGS",
    "ApiTokenRow",
    "Base",
    "EmailRow",
    "GroupMemberRow",
    "GroupRow",
    "IdentityRow",
    "InvitationRow",
    "MembershipRow",
    "NotificationPrefRow",
    "OidcProviderRow",
    "OneTimeCodeRow",
    "OrganizationRow",
    "RecoveryCodeRow",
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
HOW: Final = 64  # how a session began: `password`, `oidc:<slug>`, … (part E widened it from 32)
SLUG: Final = 40  # an OIDC provider's slug
ISSUER: Final = 2048  # an OIDC issuer's URL

# The rows of `osa_setting` the migration inserts, so the rows the app locks always exist (decision 13).
SEED_SETTINGS: Final[dict[str, Any]] = {"setup": {"step": "none"}}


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
    # The second factor (part D): the secret sealed with the secret key; with `totp_enabled_at` null it's a pending
    # one, being set up. `totp_last_step` is the last step a code was accepted for (no replay).
    totp_secret: Mapped[str | None] = mapped_column(Text)
    totp_enabled_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    totp_last_step: Mapped[int | None] = mapped_column(BigInteger)
    last_sign_in_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    last_sign_in_how: Mapped[str | None] = mapped_column(String(HOW))


class RecoveryCodeRow(Base):
    """One of a user's recovery codes (part D), as its SHA-256 hash; each works once."""

    __tablename__ = "osa_recovery_code"
    __table_args__ = (UniqueConstraint("user_id", "code_hash"),)

    id: Mapped[uuid.UUID] = _id()
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("osa_user.id", ondelete="CASCADE"), index=True)
    code_hash: Mapped[str] = mapped_column(String(HASH))
    used_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class OrganizationRow(Base):
    """A tenant: its id, as text, is the tenant id the hooks give the library."""

    __tablename__ = "osa_organization"

    id: Mapped[uuid.UUID] = _id()
    name: Mapped[str] = mapped_column(String(100))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)
    settings: Mapped[Any] = mapped_column(JSONType, default=dict, server_default=text("'{}'"))  # part D's settings
    auto_join_domains: Mapped[Any] = mapped_column(JSONType, default=list, server_default=text("'[]'"))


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
    how: Mapped[str] = mapped_column(String(HOW))  # password, setup, reset, invitation, oidc:<slug>, …
    csrf_token: Mapped[str] = mapped_column(String(64))
    address: Mapped[str] = mapped_column(String(64))
    user_agent: Mapped[str] = mapped_column(String(256))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)
    last_seen_at: Mapped[datetime] = mapped_column(UTCDateTime)
    ends_at: Mapped[datetime] = mapped_column(UTCDateTime)  # the absolute end; the idle end is last_seen_at's
    # When the user last proved it's them: the sign-in, a confirmation, or the provider's `auth_time` (None when a
    # provider didn't say).
    reauthenticated_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    # A sign-in through a provider that checks the second factor itself (part E): it passes `require_2fa` while the
    # provider still does (`oidc/exempt.py`).
    second_factor_by_provider: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())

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
    failures: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))  # slots taken (part D)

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
    owner: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())  # an instance admin's (part D)
    # sent from People (M10 spec §4.2): no groups or roles of its own, the products' default roles for an invited
    # employee instead, given while its inviter may invite people
    from_people: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    # the person it was sent to, a resource of the library's: who may invite people sees and withdraws it by them
    person_id: Mapped[str | None] = mapped_column(String(36))


class ApiTokenRow(Base):
    """An API token (part D): its SHA-256 hash and a hint, the 8 characters after `osat_`. It belongs to one
    membership: removing the member deletes it."""

    __tablename__ = "osa_api_token"
    __table_args__ = (
        ForeignKeyConstraint(
            ["organization_id", "user_id"],
            ["osa_membership.organization_id", "osa_membership.user_id"],
            ondelete="CASCADE",
        ),
    )

    id: Mapped[uuid.UUID] = _id()
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("osa_user.id", ondelete="CASCADE"), index=True)
    organization_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("osa_organization.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(100))
    token_hash: Mapped[str] = mapped_column(String(HASH), unique=True)
    hint: Mapped[str] = mapped_column(String(8))
    read_only: Mapped[bool] = mapped_column(Boolean)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)
    last_used_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    ends_at: Mapped[datetime | None] = mapped_column(UTCDateTime)

    def __repr__(self) -> str:
        return f"ApiTokenRow(id={self.id}, user_id={self.user_id})"


class OidcProviderRow(Base):
    """An OIDC provider saved by the instance admin; the environment's are not rows. Its slug
    and issuer are fixed once made: identities are bound to both. The client secret is sealed with the secret key."""

    __tablename__ = "osa_oidc_provider"

    id: Mapped[uuid.UUID] = _id()
    slug: Mapped[str] = mapped_column(String(SLUG), unique=True)
    name: Mapped[str] = mapped_column(String(100))
    issuer: Mapped[str] = mapped_column(String(ISSUER))
    client_id: Mapped[str] = mapped_column(String(255))
    client_secret: Mapped[str | None] = mapped_column(Text)  # sealed; None for a public client
    scopes: Mapped[list[str]] = mapped_column(JSONType, default=lambda: ["openid", "email", "profile"])
    email_verified_claim: Mapped[str] = mapped_column(String(255), default="email_verified")
    allow_sign_up: Mapped[bool] = mapped_column(Boolean, default=False)
    link_by_email: Mapped[bool] = mapped_column(Boolean, default=False)
    checks_second_factor: Mapped[bool] = mapped_column(Boolean, default=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    organization_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("osa_organization.id", ondelete="SET NULL")
    )
    default_groups: Mapped[list[str]] = mapped_column(JSONType, default=list)  # group ids, as text
    groups_claim: Mapped[str | None] = mapped_column(String(255))
    sync_groups: Mapped[bool] = mapped_column(Boolean, default=False)
    # The only domains whose addresses it's trusted for (IDNA 2008, lowercase); none: any.
    email_domains: Mapped[list[str]] = mapped_column(JSONType, default=list, server_default=text("'[]'"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime)

    def __repr__(self) -> str:
        return f"OidcProviderRow(id={self.id}, slug={self.slug!r})"


class IdentityRow(Base):
    """An account's identity at a provider (M7 spec §7.3): the provider's slug, its issuer and the `sub` it gives.
    One person per (provider, issuer, subject); one identity per account at a provider and issuer."""

    __tablename__ = "osa_identity"
    __table_args__ = (
        UniqueConstraint("provider", "issuer", "subject"),
        UniqueConstraint("user_id", "provider", "issuer"),
    )

    id: Mapped[uuid.UUID] = _id()
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("osa_user.id", ondelete="CASCADE"), index=True)
    provider: Mapped[str] = mapped_column(String(SLUG))
    issuer: Mapped[str] = mapped_column(String(ISSUER))
    subject: Mapped[str] = mapped_column(String(255))
    email: Mapped[str | None] = mapped_column(String(EMAIL))  # the provider's, as last seen; never the account's
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)
    last_used_at: Mapped[datetime] = mapped_column(UTCDateTime)

    def __repr__(self) -> str:
        return f"IdentityRow(id={self.id}, user_id={self.user_id}, provider={self.provider!r})"


class NotificationPrefRow(Base):
    """A member's choice for one kind of notice through one channel (M7 spec §8.4); without a row, the channel's
    default holds. It belongs to the membership: removing the member deletes it."""

    __tablename__ = "osa_notification_pref"
    __table_args__ = (
        ForeignKeyConstraint(
            ["organization_id", "user_id"],
            ["osa_membership.organization_id", "osa_membership.user_id"],
            ondelete="CASCADE",
        ),
    )

    organization_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    kind: Mapped[str] = mapped_column(String(64), primary_key=True)
    channel: Mapped[str] = mapped_column(String(64), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean)


class ProductRow(Base):
    """A product the organization added (M10 spec §2.3): only what the app needs. The product's records are the
    library's; `enabled` off hides its pages from everyone and keeps them."""

    __tablename__ = "osa_product"

    organization_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("osa_organization.id", ondelete="CASCADE"), primary_key=True
    )
    product_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)
    created_by: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("osa_user.id", ondelete="SET NULL"))


class EmailRow(Base):
    """A queued email: the whole message sealed with the secret key, since its links hold
    codes. The `email.send` job names it by id and deletes it once sent or given up."""

    __tablename__ = "osa_email"

    id: Mapped[uuid.UUID] = _id()
    kind: Mapped[str] = mapped_column(String(32))
    message: Mapped[str] = mapped_column(Text)  # sealed
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, index=True)

    def __repr__(self) -> str:
        return f"EmailRow(id={self.id}, kind={self.kind!r})"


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
