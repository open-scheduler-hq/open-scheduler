"""The `email` plugin (part E plan, decisions 3, 6 and 10), the app's own, built in: the job kind `email.send`, which
sends one queued email, and (Task 8) the notification channel `email.email`. Switched off with
`DISABLED_PLUGINS=email`, the app sends no email.

The job runs in the tenant `instance`, in the lane `send` (one SMTP conversation at a time, so a dead server holds
one of the worker's threads, not all of them), and tries again after 1, 10 and 60 minutes. Its row in `osa_email`
holds the sealed message; the job's payload only names it. The row goes once the email is sent or given up, so a job
that runs again after it sent (its lease ran out) finds nothing to send. A permanent refusal gives up at once; a
temporary one, or SMTP switched off meanwhile (an admin may be changing it), waits for the next attempt, and the last
one gives up."""

import logging
import uuid
from datetime import timedelta
from email.errors import MessageError
from typing import TYPE_CHECKING, Any, Final
from urllib.parse import urlsplit

from sqlalchemy import delete

from open_scheduler.hooks import User
from open_scheduler.plugins import GiveUp, JobKind, Retry, Running, hookimpl

from .. import __version__
from ..instance import instance
from ..org_settings import organization_settings
from ..outbox import OutgoingEmail, unsealed
from ..secrets import EMAIL_MESSAGE, SecretError
from ..storage import EmailRow, OrganizationRow, reading, writing
from .config import EMAIL_PLUGIN, smtp_config
from .render import build, envelope_address, render
from .smtp import SendFailed, send

if TYPE_CHECKING:
    from ..state import AppState

__all__ = ["APP_USER", "RETRIES", "SEND", "EmailPlugin"]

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


class EmailPlugin:
    """The plugin object `create_app` gives the library; `attach` gives it the app's state, made after it."""

    OPEN_SCHEDULER_NAME = EMAIL_PLUGIN
    OPEN_SCHEDULER_REQUIRES = f"=={__version__}"  # it ships with the app, whose version moves with the core's

    def __init__(self) -> None:
        self._state: AppState | None = None

    def attach(self, state: "AppState") -> None:
        self._state = state

    @hookimpl
    def job_kinds(self) -> list[JobKind]:
        return [JobKind(SEND, self._send, retries=RETRIES, lane=lambda payload: "send")]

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
        host = urlsplit(state.settings.public_url).hostname or "localhost"
        try:
            rendered = render(message, instance_name=instance_name, fallback_locale=self._language(state, message))
            built = build(rendered, to=message.to, to_name=message.to_name, sender=config.sender, local_hostname=host)
        except (ValueError, MessageError) as error:  # a value it needs is missing, an address doesn't read
            _forget(state, email_id)
            raise GiveUp(f"the {message.kind} email can't be made ({type(error).__name__})") from None
        try:
            send(config, built, tls=state.tls, local_hostname=host, smtputf8=envelope_address(message.to)[1])
        except SendFailed as failure:
            if failure.permanent or last:
                _forget(state, email_id)
                raise GiveUp(str(failure)) from None
            raise Retry(str(failure)) from None
        try:
            _forget(state, email_id)
        except Exception:  # it went: running the job again would send it twice; housekeeping deletes the row
            _log.exception("an email (%s) was sent, but its row couldn't be deleted", message.kind)

    @staticmethod
    def _language(state: "AppState", message: OutgoingEmail) -> str | None:
        """The language of the organization the email is about, for a recipient who chose none."""
        if message.organization_id is None or message.locale is not None:
            return None
        with reading(state.database) as s:
            row = s.get(OrganizationRow, message.organization_id)
            return organization_settings(row).language if row is not None else None
