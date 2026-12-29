"""The `email` plugin, the app's own, built in: the job kind `email.send`, which
sends one queued email, and the notification channel `email.email`. Switched off with `DISABLED_PLUGINS=email`, the
app sends no email.

The job runs in the tenant `instance`, in the lane `send` (one SMTP conversation at a time, so a dead server holds
one of the worker's threads, not all of them), and tries again after 1, 10 and 60 minutes. Its row in `osa_email`
holds the sealed message; the job's payload only names it. The row goes once the email is sent or given up, so a job
that runs again after it sent (its lease ran out) finds nothing to send. A permanent refusal gives up at once; a
temporary one, or SMTP switched off meanwhile (an admin may be changing it), waits for the next attempt, and the last
one gives up.

The channel (decision 10) writes to a member of the notice's organization, not disabled, with a verified address,
while SMTP is set; otherwise it delivers nothing, without an error or a retry. It sends at once (the library runs
each delivery as a job of its own, with these retries), in the recipient's language and time zone, else the
organization's language and UTC, with links to the booking (or the inbox) and to the member's notification settings,
the latter also as `List-Unsubscribe`."""

import logging
import uuid
from collections.abc import Mapping
from datetime import timedelta
from email.errors import MessageError
from typing import TYPE_CHECKING, Any, Final
from urllib.parse import urlsplit

from sqlalchemy import delete, select

from open_scheduler.hooks import User
from open_scheduler.plugins import Delivery, GiveUp, JobKind, NotificationChannel, Retry, Running, hookimpl
from open_scheduler.schemas import PrivateBookingOut, SeriesOut
from open_scheduler.storage import database_busy

from .. import __version__
from ..accounts import user_by_email
from ..instance import instance
from ..org_settings import organization_settings
from ..outbox import OutgoingEmail, unsealed
from ..secrets import EMAIL_MESSAGE, SecretError
from ..storage import EmailRow, MembershipRow, OrganizationRow, UserRow, reading, writing
from . import smtp as transport
from .config import EMAIL_CHANNEL, EMAIL_PLUGIN, SmtpConfig, smtp_config
from .render import build, envelope_address, render
from .smtp import SendFailed, send

if TYPE_CHECKING:
    from ..state import AppState

__all__ = ["APP_USER", "RETRIES", "SEND", "EmailPlugin", "send_now"]

APP_USER: Final = User(id="open-scheduler-app", display_name="Open Scheduler")  # whom the app's own writes name
SEND: Final = "email.send"
RETRIES: Final = (timedelta(minutes=1), timedelta(minutes=10), timedelta(minutes=60))

_log: Final = logging.getLogger("open_scheduler_app.mail")


def _email_id(payload: dict[str, Any]) -> uuid.UUID:
    try:
        return uuid.UUID(str(payload["email_id"]))
    except (KeyError, ValueError):
        raise GiveUp("the job names no queued email") from None


def _forget(state: "AppState", email_id: uuid.UUID) -> None:
    with writing(state.database) as s:
        s.execute(delete(EmailRow).where(EmailRow.id == email_id))


def _language(state: "AppState", message: OutgoingEmail) -> str | None:
    """For a recipient who chose no language: the language of the organization the email is about; for an email
    about none (an account's), the one their organizations agree on, if they set one."""
    if message.locale is not None:
        return None
    with reading(state.database) as s:
        if message.organization_id is not None:
            row = s.get(OrganizationRow, message.organization_id)
            return organization_settings(row).language if row is not None else None
        user = user_by_email(s, message.to)
        if user is None:
            return None
        rows = s.scalars(
            select(OrganizationRow)
            .join(MembershipRow, MembershipRow.organization_id == OrganizationRow.id)
            .where(MembershipRow.user_id == user.id)
        )
        languages = {organization_settings(row).language for row in rows}
        return languages.pop() if len(languages) == 1 else None


def _uuid(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value)
    except ValueError:
        return None  # the tenant `instance`, or a user the app didn't make


def _subject_link(here: str, delivery: Delivery) -> str:
    """The booking's or the series' page; the inbox for a notice without one, or about a booking the recipient may
    see only as private (its id there isn't the booking's)."""
    subject = delivery.subject
    if subject is None or isinstance(subject, PrivateBookingOut):
        return f"{here}/inbox"
    return f"{here}/{'series' if isinstance(subject, SeriesOut) else 'bookings'}/{subject.id}"


def send_now(
    state: "AppState",
    config: SmtpConfig,
    message: OutgoingEmail,
    *,
    instance_name: str,
    fallback_locale: str | None,
    message_id: uuid.UUID | None = None,
    headers: Mapping[str, str] | None = None,
) -> None:
    """Make `message` (with any `headers`) and send it through `config` now, under `mail.smtp`'s timeout and deadline:
    `SendFailed` when the server didn't take it; ValueError or MessageError when it can't be made (a value missing, an
    address that won't encode). `message_id`: the same whenever this email is sent again, as by a job that was cut off
    right after it had sent it."""
    host = urlsplit(state.settings.public_url).hostname or "localhost"  # the EHLO name and Message-ID's: no lookup
    rendered = render(message, instance_name=instance_name, fallback_locale=fallback_locale)
    built = build(
        rendered,
        to=message.to,
        to_name=message.to_name,
        sender=config.sender,
        local_hostname=host,
        message_id=message_id,
        headers=headers,
    )
    smtputf8 = envelope_address(message.to)[1]
    send(
        config,
        built,
        tls=state.tls,
        local_hostname=host,
        smtputf8=smtputf8,
        timeout=transport.TIMEOUT,
        deadline=transport.DEADLINE,
    )


MESSAGES: Final = {
    "en": {
        "email.plugin.name": "Email",
        "email.plugin.about": "Sends notifications by email, once email is set up for the instance.",
    },
    "de": {
        "email.plugin.name": "E-Mail",
        "email.plugin.about": (
            "Verschickt Benachrichtigungen per E-Mail, sobald E-Mail für die Instanz eingerichtet ist."
        ),
    },
}


class EmailPlugin:
    """The plugin object `create_app` gives the library; `attach` gives it the app's state, made after it."""

    OPEN_SCHEDULER_NAME = EMAIL_PLUGIN
    OPEN_SCHEDULER_REQUIRES = f"=={__version__}"  # it ships with the app, whose version moves with the core's

    def __init__(self) -> None:
        self._state: AppState | None = None

    def attach(self, state: "AppState") -> None:
        self._state = state

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {locale: dict(texts) for locale, texts in MESSAGES.items()}

    @hookimpl
    def job_kinds(self) -> list[JobKind]:
        return [JobKind(SEND, self._send, retries=RETRIES, lane=lambda payload: "send")]

    @hookimpl
    def notification_channels(self) -> list[NotificationChannel]:
        return [NotificationChannel(EMAIL_CHANNEL, self._deliver, retries=RETRIES)]

    def _deliver(self, delivery: Delivery) -> None:
        state = self._state
        if state is None or not state.ready:
            raise Retry("the app hasn't started")
        config = smtp_config(state)
        organization_id, user_id = _uuid(delivery.tenant_id), _uuid(delivery.recipient.id)
        if config is None or organization_id is None or user_id is None:
            return
        with reading(state.database) as s:
            user = s.get(UserRow, user_id)
            organization = s.get(OrganizationRow, organization_id)
            member = s.get(MembershipRow, (organization_id, user_id))
            if user is None or organization is None or member is None:
                return
            if user.disabled_at is not None or user.email_verified_at is None:
                return
            instance_name = instance(s).name
            language = organization_settings(organization).language
            to, to_name, locale, zone = user.email, user.display_name, user.locale or language or "en", user.time_zone
            organization_name = organization.name
        texts = delivery.texts(locale, zone)  # None: the workspace's zone
        here = f"{state.settings.public_url}/o/{organization_id}"
        settings_link = f"{here}/settings/notifications"
        message = OutgoingEmail(
            "notice",
            to,
            {
                "title": texts.title,
                "lines": "\n".join(texts.lines),
                "link": _subject_link(here, delivery),
                "settings_link": settings_link,
                "organization": organization_name,
            },
            locale,
            to_name=to_name,
            organization_id=organization_id,
        )
        try:
            send_now(
                state,
                config,
                message,
                instance_name=instance_name,
                fallback_locale=None,
                message_id=uuid.uuid5(delivery.notice_id, delivery.recipient.id),  # one notice goes to several
                headers={"List-Unsubscribe": f"<{settings_link}>"},
            )
        except SendFailed as failure:
            if failure.permanent:
                raise GiveUp(str(failure)) from None
            raise Retry(str(failure)) from None
        except (ValueError, MessageError) as error:
            raise GiveUp(f"the {delivery.kind} email can't be made ({type(error).__name__})") from None

    def _send(self, running: Running) -> None:
        state = self._state
        if state is None or not state.ready:
            raise Retry("the app hasn't started")
        email_id = _email_id(running.job.payload)
        last = running.job.attempt > len(RETRIES)
        with reading(state.database) as s:
            row = s.get(EmailRow, email_id)
            if row is None:
                return  # sent, or given up, already
            sealed = row.message
            instance_name = instance(s).name
        try:
            message = unsealed(state.box.open(sealed, where=EMAIL_MESSAGE, row_id=email_id))
        except (SecretError, ValueError):
            _forget(state, email_id)
            raise GiveUp("the queued email can't be opened (the secret key changed?)") from None
        config = smtp_config(state)
        if config is None:
            if last:
                _forget(state, email_id)
                raise GiveUp("SMTP is off")
            raise Retry("SMTP is off")
        try:
            language = _language(state, message)
            send_now(state, config, message, instance_name=instance_name, fallback_locale=language, message_id=email_id)
        except SendFailed as failure:
            if failure.permanent or last:
                _forget(state, email_id)
                raise GiveUp(str(failure)) from None
            raise Retry(str(failure)) from None
        except (ValueError, MessageError) as error:  # a value it needs is missing, an address doesn't read
            _forget(state, email_id)
            raise GiveUp(f"the {message.kind} email can't be made ({type(error).__name__})") from None
        try:
            _forget(state, email_id)
        except Exception as error:  # it went: running the job again would send it twice; housekeeping deletes the row
            if database_busy(error):
                _log.warning("an email (%s) was sent; its row goes later: the database is busy", message.kind)
            else:
                _log.exception("an email (%s) was sent, but its row couldn't be deleted", message.kind)
