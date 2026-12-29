"""Notification preferences and the email channel: every channel listed
(`inbox`, `email.email` while SMTP is set, other plugins'), the defaults, a person's changes, the host hook the
library asks, and whom the email channel writes to."""

import dataclasses
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from email import message_from_bytes
from email.policy import default
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.hooks import User
from open_scheduler.plugins import (
    Delivery,
    GiveUp,
    NotificationChannel,
    RenderedTexts,
    Retry,
    hookimpl,
)
from open_scheduler.storage import Database
from open_scheduler_app.hooks import AppHooks
from open_scheduler_app.storage import MembershipRow, NotificationPrefRow, UserRow, reading, writing

from ..conftest import FakeClock, Secrets
from ..helpers import LOCAL
from ..smtp_server import SmtpServer
from .conftest import World, email_text, make_world, problem

APP = "/api/app/v1"
# M8 part D adds booking.overdue: a loan out past its end, emailed by default.
KINDS = sorted(
    [
        *(
            f"{subject}.{what}"
            for subject in ("booking", "series")
            for what in (
                "requested", "stage_approved", "approved", "declined", "cancelled", "booked_for_you", "changed",
                "deleted",
            )
        ),
        "booking.overdue",
        "products.leave_waiting",  # Leave's reminder (M10 spec §5.4)
        "products.equipment_return_due",  # Equipment's (M10 spec §6.4)
        "products.qualification_expiring",
        "products.qualifications_expiring",
    ]
)  # fmt: skip
EMAILED = {
    "requested", "stage_approved", "approved", "declined", "cancelled", "booked_for_you", "overdue", "leave_waiting",
    "equipment_return_due", "qualification_expiring", "qualifications_expiring",
}  # fmt: skip


@dataclass
class Acme:
    world: World
    alice: UserRow
    id: uuid.UUID

    def call(self, method: str, body: Any = None, *, user: UserRow | None = None) -> Any:
        who = user or self.alice
        session = self.world.sessions.get(who.id) or self.world.sign_in(who, self.id)
        return self.world.call(method, f"{APP}/me/notifications", body, session=session, organization=self.id)

    def preferences(self, user: UserRow | None = None) -> dict[str, Any]:
        response = self.call("GET", user=user)
        assert response.status_code == 200, response.text
        return response.json()

    def channels_of(self, kind: str) -> dict[str, bool]:
        return {found["kind"]: found["channels"] for found in self.preferences()["kinds"]}[kind]

    def member(self, email: str, **options: Any) -> UserRow:
        user = self.world.user(email, **options)
        with writing(self.world.database) as s:
            s.add(MembershipRow(organization_id=self.id, user_id=user.id, joined_at=self.world.clock.now()))
        return user

    def hooks(self) -> AppHooks:
        found = self.world.state.scheduler.hooks
        assert isinstance(found, AppHooks)
        return found


def acme_in(world: World) -> Acme:
    alice = world.user("alice@x.example", "Alice")
    return Acme(world, alice, world.organization("Acme", alice))


def setting(kind: str, channel: str, enabled: bool) -> dict[str, Any]:
    return {"kind": kind, "channel": channel, "enabled": enabled}


# --- preferences ------------------------------------------------------------------------------------------------------


def test_without_smtp_only_the_inbox_is_listed(world: World) -> None:
    body = acme_in(world).preferences()
    assert body["channels"] == ["inbox"]
    assert [found["kind"] for found in body["kinds"]] == KINDS
    for found in body["kinds"]:
        assert found["channels"] == {"inbox": True}
        assert found["email_default"] is (found["kind"].split(".")[1] in EMAILED)


def test_with_smtp_email_follows_each_kinds_default(mail_world: World) -> None:
    acme = acme_in(mail_world)
    assert acme.preferences()["channels"] == ["inbox", "email.email"]
    assert acme.channels_of("booking.requested") == {"inbox": True, "email.email": True}
    assert acme.channels_of("booking.changed") == {"inbox": True, "email.email": False}


def test_a_change_is_kept_and_read_back(mail_world: World) -> None:
    acme = acme_in(mail_world)
    settings = [
        setting("booking.requested", "email.email", False),
        setting("booking.changed", "email.email", True),
        setting("booking.deleted", "inbox", False),
    ]
    put = acme.call("PUT", {"settings": settings})
    assert put.status_code == 200, put.text
    assert put.json() == acme.preferences()
    assert acme.channels_of("booking.requested") == {"inbox": True, "email.email": False}
    assert acme.channels_of("booking.changed") == {"inbox": True, "email.email": True}
    assert acme.channels_of("booking.deleted") == {"inbox": False, "email.email": False}
    acme.call("PUT", {"settings": [setting("booking.requested", "email.email", True)]})
    assert acme.channels_of("booking.requested") == {"inbox": True, "email.email": True}


def test_preferences_are_each_members_own(mail_world: World) -> None:
    acme = acme_in(mail_world)
    bob = acme.member("bob@x.example")
    acme.call("PUT", {"settings": [setting("booking.requested", "email.email", False)]})
    assert acme.channels_of("booking.requested")["email.email"] is False
    bobs = {found["kind"]: found["channels"] for found in acme.preferences(bob)["kinds"]}
    assert bobs["booking.requested"]["email.email"] is True


@pytest.mark.parametrize(
    ("given", "field", "code"),
    [
        (setting("booking.nothing", "inbox", False), "kind", "notice.unknown_kind"),
        (setting("booking.requested", "email.email", False), "channel", "notice.unknown_channel"),  # no SMTP
        (setting("booking.requested", "pager.page", False), "channel", "notice.unknown_channel"),
    ],
)
def test_unknown_kinds_and_channels_are_refused(world: World, given: dict[str, Any], field: str, code: str) -> None:
    acme = acme_in(world)
    answer = acme.call("PUT", {"settings": [setting("booking.changed", "inbox", False), given]})
    body = problem(answer, 422, "validation_failed")
    assert [(item["code"], item["path"]) for item in body["errors"]] == [(code, ["body", "settings", 1, field])]
    with reading(world.database) as s:
        assert list(s.scalars(select(NotificationPrefRow))) == []


def test_naming_a_setting_twice_is_refused(world: World) -> None:
    acme = acme_in(world)
    twice = [setting("booking.changed", "inbox", False), setting("booking.changed", "inbox", True)]
    problem(acme.call("PUT", {"settings": twice}), 422, "validation_failed")


def test_the_hook_answers_the_table(mail_world: World) -> None:
    acme = acme_in(mail_world)
    hooks, tenant, alice = acme.hooks(), str(acme.id), str(acme.alice.id)
    assert set(hooks.notice_channels(tenant, alice, "booking.requested") or ()) == {"inbox", "email.email"}
    assert set(hooks.notice_channels(tenant, alice, "booking.changed") or ()) == {"inbox"}
    acme.call("PUT", {"settings": [setting("booking.requested", "email.email", False)]})
    assert set(hooks.notice_channels(tenant, alice, "booking.requested") or ()) == {"inbox"}
    assert hooks.notice_channels("instance", alice, "booking.requested") is None


def test_without_smtp_the_hook_never_names_email(world: World) -> None:
    acme = acme_in(world)
    with writing(world.database) as s:  # stored while SMTP was set
        s.add(NotificationPrefRow(organization_id=acme.id, user_id=acme.alice.id, kind="booking.changed",
                                  channel="email.email", enabled=True))  # fmt: skip
    found = acme.hooks().notice_channels(str(acme.id), str(acme.alice.id), "booking.changed")
    assert set(found or ()) == {"inbox"}


class Pager:
    """A plugin with a channel the app knows nothing of."""

    OPEN_SCHEDULER_NAME = "pager"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def notification_channels(self) -> list[NotificationChannel]:
        return [NotificationChannel("pager.page", lambda delivery: None)]


@pytest.fixture
def pager_world(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[World]:
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets, plugins=[Pager()]) as world:
        yield world


def test_another_plugins_channel_is_listed_and_on_by_default(pager_world: World) -> None:
    acme = acme_in(pager_world)
    assert acme.preferences()["channels"] == ["inbox", "pager.page"]
    assert acme.channels_of("booking.changed") == {"inbox": True, "pager.page": True}
    hooks, tenant, alice = acme.hooks(), str(acme.id), str(acme.alice.id)
    assert set(hooks.notice_channels(tenant, alice, "booking.changed") or ()) == {"inbox", "pager.page"}
    acme.call("PUT", {"settings": [setting("booking.changed", "pager.page", False)]})
    assert set(hooks.notice_channels(tenant, alice, "booking.changed") or ()) == {"inbox"}


def test_a_removed_members_preferences_go(mail_world: World) -> None:
    acme = acme_in(mail_world)
    bob = acme.member("bob@x.example")
    assert acme.call("PUT", {"settings": [setting("booking.changed", "inbox", False)]}, user=bob).status_code == 200
    with reading(mail_world.database) as s:
        assert len(list(s.scalars(select(NotificationPrefRow).where(NotificationPrefRow.user_id == bob.id)))) == 1
    with writing(mail_world.database) as s:
        found = s.get(MembershipRow, (acme.id, bob.id))
        assert found is not None
        s.delete(found)
    with reading(mail_world.database) as s:
        assert list(s.scalars(select(NotificationPrefRow).where(NotificationPrefRow.user_id == bob.id))) == []


# --- the email channel ------------------------------------------------------------------------------------------------


def delivery(
    acme: Acme, user_id: str, *, tenant: str | None = None, seen: list[tuple[str, str | None]] | None = None
) -> Delivery:
    def texts(locale: str, zone: str | None) -> RenderedTexts:
        if seen is not None:
            seen.append((locale, zone))
        return RenderedTexts(f"Title in {locale}", ("Line one", f"Zone {zone}"))

    return Delivery(
        notice_id=uuid.uuid4(),
        tenant_id=tenant or str(acme.id),
        kind="booking.requested",
        recipient=User(id=user_id),
        level="ids",
        subject=None,
        workspace_id=None,
        workspace_name=None,
        actor_name=None,
        comment=None,
        texts=texts,
    )


def deliver(world: World, given: Delivery) -> None:
    world.state.scheduler.plugins.channels["email.email"].deliver(given)


def test_the_channel_emails_a_member_with_links_to_the_inbox_and_the_settings(
    mail_world: World, smtp: SmtpServer
) -> None:
    acme = acme_in(mail_world)
    seen: list[tuple[str, str | None]] = []
    deliver(mail_world, delivery(acme, str(acme.alice.id), seen=seen))
    [received] = smtp.received
    message = message_from_bytes(received.data, policy=default)
    settings = f"{LOCAL}/o/{acme.id}/settings/notifications"
    assert received.rcpt_to == ("alice@x.example",) and message["Subject"] == "Title in en"
    assert message["List-Unsubscribe"] == f"<{settings}>"
    text = email_text(received.data)
    assert "Line one" in text
    # Alice chose no zone: the times are in the workspace's, not UTC.
    assert seen == [("en", None)]
    assert f"{LOCAL}/o/{acme.id}/inbox" in text and settings in text


def test_a_notice_that_goes_twice_keeps_its_message_id(mail_world: World, smtp: SmtpServer) -> None:
    """Its job runs again when the process ended before it could say that the email went. A notice's emails to two
    people are two."""
    acme = acme_in(mail_world)
    bob = acme.member("bob@x.example")
    given = delivery(acme, str(acme.alice.id))
    for one in (given, given, dataclasses.replace(given, recipient=User(id=str(bob.id))), delivery(acme, str(bob.id))):
        deliver(mail_world, one)
    first, again, other, another = (message_from_bytes(found.data, policy=default) for found in smtp.received)
    assert first["Message-ID"] == again["Message-ID"]
    assert len({message["Message-ID"] for message in (first, other, another)}) == 3


def test_the_channel_uses_the_recipients_language_and_zone(mail_world: World, smtp: SmtpServer) -> None:
    acme = acme_in(mail_world)
    with writing(mail_world.database) as s:
        alice = s.get(UserRow, acme.alice.id)
        assert alice is not None
        alice.locale, alice.time_zone = "de", "Europe/Berlin"
    seen: list[tuple[str, str | None]] = []
    deliver(mail_world, delivery(acme, str(acme.alice.id), seen=seen))
    assert seen == [("de", "Europe/Berlin")]
    assert message_from_bytes(smtp.received[0].data, policy=default)["Subject"] == "Title in de"


def test_the_channel_skips_whom_it_mustnt_write_to(mail_world: World, smtp: SmtpServer) -> None:
    acme = acme_in(mail_world)
    outsider = mail_world.user("olga@x.example")
    unverified = acme.member("carol@x.example", verified=False)
    disabled = acme.member("dave@x.example")
    with writing(mail_world.database) as s:
        found = s.get(UserRow, disabled.id)
        assert found is not None
        found.disabled_at = mail_world.clock.now()
    for user_id in (str(outsider.id), str(unverified.id), str(disabled.id), "not-a-uuid", str(uuid.uuid4())):
        deliver(mail_world, delivery(acme, user_id))
    deliver(mail_world, delivery(acme, str(acme.alice.id), tenant="instance"))
    assert smtp.received == []


def test_the_channel_without_smtp_delivers_nothing(world: World) -> None:
    acme = acme_in(world)
    deliver(world, delivery(acme, str(acme.alice.id)))  # no error, no retry


@pytest.mark.parametrize(("reply", "raised"), [("451 4.3.0 later", Retry), ("550 5.1.1 unknown", GiveUp)])
def test_the_channel_retries_a_temporary_refusal_only(
    mail_world: World, smtp: SmtpServer, reply: str, raised: type[Exception]
) -> None:
    acme = acme_in(mail_world)
    smtp.behavior.rcpt_reply = reply
    with pytest.raises(raised) as caught:
        deliver(mail_world, delivery(acme, str(acme.alice.id)))
    assert "alice" not in str(caught.value)
