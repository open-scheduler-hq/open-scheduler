"""Notification preferences (M7 spec §8.4, §2.7; part E plan, decision 27): which channels a member wants each kind
of notice through, in one organization.

Every channel is listed: `inbox`, `email.email` while SMTP is set, and the active plugins' own, so the app never
switches off a plugin's channel it knows nothing of. A channel is on unless the member switched it off, but
`email.email` follows the kind's `email_default`. Only what a member set is stored (`osa_notification_pref`, which
goes with the membership). The library asks `AppHooks.notice_channels`, which answers `enabled`."""

import uuid
from collections.abc import Sequence
from typing import TYPE_CHECKING, Final

from sqlalchemy import select
from sqlalchemy.orm import Session

from .errors import AppError, error_item
from .mail.config import EMAIL_CHANNEL, smtp_config
from .storage import MembershipRow, NotificationPrefRow

if TYPE_CHECKING:
    from .api.schemas import PreferenceIn, PreferencesOut
    from .state import AppState

__all__ = ["INBOX", "channels", "enabled", "kinds", "store", "table"]

INBOX: Final = "inbox"  # the library's own channel: a notice in the member's inbox


def channels(state: "AppState") -> list[str]:
    """`inbox`, then the active plugins' channels by name; `email.email` only while SMTP is set."""
    smtp = smtp_config(state) is not None
    return [INBOX, *(name for name in sorted(state.scheduler.plugins.channels) if smtp or name != EMAIL_CHANNEL)]


def kinds(state: "AppState") -> list[tuple[str, bool]]:
    """Every kind of notice the active plugins make, by name, with whether it's emailed by default."""
    return sorted((name, kind.email_default) for name, kind in state.scheduler.plugins.notice_kinds.items())


def _default(channel: str, email_default: bool) -> bool:
    return email_default if channel == EMAIL_CHANNEL else True


def _stored(
    s: Session, organization_id: uuid.UUID, user_id: uuid.UUID, kind: str | None = None
) -> dict[tuple[str, str], bool]:
    query = select(NotificationPrefRow).where(
        NotificationPrefRow.organization_id == organization_id, NotificationPrefRow.user_id == user_id
    )
    if kind is not None:
        query = query.where(NotificationPrefRow.kind == kind)
    return {(row.kind, row.channel): row.enabled for row in s.scalars(query)}


def enabled(s: Session, state: "AppState", organization_id: uuid.UUID, user_id: uuid.UUID, kind: str) -> set[str]:
    """The channels the member wants `kind` through (never `email.email` without SMTP)."""
    email_default = dict(kinds(state)).get(kind, False)
    stored = _stored(s, organization_id, user_id, kind)
    return {channel for channel in channels(state) if stored.get((kind, channel), _default(channel, email_default))}


def table(s: Session, state: "AppState", organization_id: uuid.UUID, user_id: uuid.UUID) -> "PreferencesOut":
    """Every channel, and for every kind whether the member gets it through each."""
    from .api.schemas import KindPreferencesOut, PreferencesOut  # the schemas import the app's settings

    listed = channels(state)
    stored = _stored(s, organization_id, user_id)
    return PreferencesOut(
        channels=listed,
        kinds=[
            KindPreferencesOut(
                kind=kind,
                email_default=email_default,
                channels={channel: stored.get((kind, channel), _default(channel, email_default)) for channel in listed},
            )
            for kind, email_default in kinds(state)
        ],
    )


def store(
    s: Session,
    state: "AppState",
    organization_id: uuid.UUID,
    user_id: uuid.UUID,
    settings: Sequence["PreferenceIn"],
) -> None:
    """Keep the member's settings; the others stay. 422 `validation_failed` with `notice.unknown_kind`,
    `notice.unknown_channel` or `value.duplicate` at the setting; 403 `organization.not_member` for a member removed
    meanwhile. The member's row is locked first, so two changes at once don't both insert."""
    known_kinds = dict(kinds(state))
    known_channels = set(channels(state))
    errors: list[dict[str, object]] = []
    seen: set[tuple[str, str]] = set()
    for index, item in enumerate(settings):
        path: list[str | int] = ["body", "settings", index]
        if item.kind not in known_kinds:
            errors.append(error_item("notice.unknown_kind", [*path, "kind"]))
        elif item.channel not in known_channels:
            errors.append(error_item("notice.unknown_channel", [*path, "channel"]))
        elif (item.kind, item.channel) in seen:
            errors.append(error_item("value.duplicate", path))
        seen.add((item.kind, item.channel))
    if errors:
        raise AppError(422, "validation_failed", errors=errors)
    member = s.scalar(
        select(MembershipRow)
        .where(MembershipRow.organization_id == organization_id, MembershipRow.user_id == user_id)
        .with_for_update()
    )
    if member is None:
        raise AppError(403, "organization.not_member")
    for item in settings:
        row = s.get(NotificationPrefRow, (organization_id, user_id, item.kind, item.channel))
        if row is None:
            s.add(
                NotificationPrefRow(
                    organization_id=organization_id,
                    user_id=user_id,
                    kind=item.kind,
                    channel=item.channel,
                    enabled=item.enabled,
                )
            )
        else:
            row.enabled = item.enabled
