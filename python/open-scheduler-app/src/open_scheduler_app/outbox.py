"""Emails. A request queues them and they go after its
transaction commits, so an email never tells of something that was rolled back, and sending never holds the
database's write lock. With SMTP set, `JobOutbox` seals each one into `osa_email` and queues the `email` plugin's job,
which sends it; without, it logs that an email wasn't sent, naming its kind and a masked address, never what it
holds."""

import contextlib
import json
import logging
import uuid
from collections.abc import Collection, Generator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final, Literal, Protocol, cast, get_args

from sqlalchemy import delete, select

from open_scheduler.storage import database_busy

from .secrets import EMAIL_MESSAGE, SecretError
from .storage import EmailRow, reading, writing

if TYPE_CHECKING:
    from .state import AppState

__all__ = [
    "KINDS",
    "JobOutbox",
    "Kind",
    "LoggingOutbox",
    "Outbox",
    "OutgoingEmail",
    "Pending",
    "masked_email",
    "outgoing",
    "sealed_form",
    "unsealed",
]

# Every kind of email the app sends; `mail/messages` has each one's texts in every language.
Kind = Literal[
    "verify_email",
    "reset_password",
    "invitation",
    "change_email",
    "change_email_taken",
    "email_changed",
    "second_factor_removed",
    "second_factor_locked",
    "sign_up_existing",
    "password_changed",
    "identity_linked",
    "smtp_test",
    "notice",
    "visitor",
]
KINDS: Final[tuple[Kind, ...]] = get_args(Kind)

_log: Final = logging.getLogger("open_scheduler_app.outbox")


def masked_email(address: str) -> str:
    """`a…@example.com`: enough to tell which account, too little to read the address."""
    local, _, domain = address.rpartition("@")
    return f"{local[:1]}…@{domain}" if local else "…"


@dataclass(frozen=True)
class OutgoingEmail:
    """An email to send: its `kind`, the stored address `to`, the `values` it fills in (links with codes among them),
    the recipient's locale and display name, and the organization it's about, whose language it's in when the
    recipient chose none. `about`: a name to withdraw it by while it waits (`Outbox.withdraw`). Its
    `repr` shows neither the address nor a value."""

    kind: Kind
    to: str
    values: Mapping[str, str] = field(default_factory=dict[str, str])
    locale: str | None = None
    to_name: str | None = None
    organization_id: uuid.UUID | None = None
    about: str | None = None

    def __repr__(self) -> str:
        return f"OutgoingEmail(kind={self.kind!r}, to={masked_email(self.to)!r}, values={sorted(self.values)})"


class Outbox(Protocol):
    def send(self, message: OutgoingEmail, *, tried_again: bool = False) -> None:
        """`tried_again`: the caller sends it once more when the database was too busy to queue it, so that error
        (`database_busy`) is raised, with nothing queued. Any other failure is logged, and what the caller did
        stands."""
        ...

    def withdraw(self, kind: Kind, about: Collection[str], *, organization_id: uuid.UUID | None) -> None:
        """Don't send the organization's emails of this kind that still wait and are about one of `about`. It raises
        what goes wrong: they may still go then, and the caller mustn't say otherwise."""
        ...


class LoggingOutbox:
    """The outbox without SMTP."""

    def send(self, message: OutgoingEmail, *, tried_again: bool = False) -> None:
        _log.info("email not sent (no SMTP): %s to %s", message.kind, masked_email(message.to))

    def withdraw(self, kind: Kind, about: Collection[str], *, organization_id: uuid.UUID | None) -> None:
        """Nothing waits here."""


_NOT_SENT: Final = LoggingOutbox()


def sealed_form(message: OutgoingEmail) -> bytes:
    """What `osa_email` seals: the message as JSON."""
    found = {
        "kind": message.kind,
        "to": message.to,
        "values": dict(message.values),
        "locale": message.locale,
        "to_name": message.to_name,
        "organization_id": str(message.organization_id) if message.organization_id is not None else None,
        "about": message.about,
    }
    return json.dumps(found, ensure_ascii=False).encode()


def unsealed(data: bytes) -> OutgoingEmail:
    """The message `sealed_form` gave; ValueError for anything else."""
    try:
        found = cast("dict[str, Any]", json.loads(data))
        kind = found["kind"]
        if kind not in KINDS:
            raise ValueError(f"no kind of email is called {kind!r}")
        values = cast("dict[str, str]", found["values"])
        organization = found["organization_id"]
        return OutgoingEmail(
            kind=kind,
            to=str(found["to"]),
            values={str(name): str(value) for name, value in values.items()},
            locale=found["locale"],
            to_name=found["to_name"],
            organization_id=uuid.UUID(organization) if organization is not None else None,
            about=found.get("about"),  # one queued by an earlier version has none
        )
    except (KeyError, TypeError, AttributeError, json.JSONDecodeError) as error:
        raise ValueError(f"a queued email that doesn't read ({type(error).__name__})") from None


class JobOutbox:
    """The app's outbox: with SMTP set (`mail.config.smtp_config`), each email is sealed into `osa_email` (an app
    write), then the `email.send` job naming only its row is queued (a library write), each committing on its own;
    without, it logs as `LoggingOutbox`. A failure to queue one is logged with the email's kind only, and raises
    nothing, since what the request did stands; but see `Outbox.send`. `attach` gives it the app's state, which is made
    after it."""

    def __init__(self) -> None:
        self._state: AppState | None = None

    def attach(self, state: "AppState") -> None:
        self._state = state

    def send(self, message: OutgoingEmail, *, tried_again: bool = False) -> None:
        from .mail.config import smtp_config  # the mail package renders `OutgoingEmail`s: imported when used

        state = self._state
        if state is None or smtp_config(state) is None:
            _NOT_SENT.send(message)
            return
        email_id: uuid.UUID | None = None
        try:
            email_id = self._store(message)
            self._queue(email_id)
        except Exception as error:
            if email_id is not None:  # without its job it never goes; housekeeping deletes it when this can't
                with contextlib.suppress(Exception), writing(state.database) as s:
                    s.execute(delete(EmailRow).where(EmailRow.id == email_id))
            if tried_again and database_busy(error):
                raise
            _log.exception("an email (%s) couldn't be queued", message.kind)

    def withdraw(self, kind: Kind, about: Collection[str], *, organization_id: uuid.UUID | None) -> None:
        """What an email is about is sealed with it, so those that wait are opened. The job of one that is gone does
        nothing. They are read first: a busy database is no reason to fail where none of them waits."""
        state = self._state
        if state is None or not about:
            return
        found: list[uuid.UUID] = []
        with reading(state.database) as s:
            for row in s.scalars(select(EmailRow).where(EmailRow.kind == kind)).all():
                try:
                    message = unsealed(state.box.open(row.message, where=EMAIL_MESSAGE, row_id=row.id))
                except (SecretError, ValueError):
                    continue  # its job gives it up
                if message.about in about and message.organization_id == organization_id:
                    found.append(row.id)
        if found:
            with writing(state.database) as s:
                s.execute(delete(EmailRow).where(EmailRow.id.in_(found)))

    def _store(self, message: OutgoingEmail) -> uuid.UUID:
        state = self._attached()
        email_id = uuid.uuid4()
        sealed = state.box.seal(sealed_form(message), where=EMAIL_MESSAGE, row_id=email_id)
        with writing(state.database) as s:
            s.add(EmailRow(id=email_id, kind=message.kind, message=sealed, created_at=state.clock.now()))
        return email_id

    def _queue(self, email_id: uuid.UUID) -> None:
        from open_scheduler.plugins import queue

        from .hooks import INSTANCE_TENANT
        from .mail.plugin import APP_USER, SEND

        state = self._attached()
        with state.scheduler.session(INSTANCE_TENANT, APP_USER) as session, session.write() as s:
            queue(s, SEND, {"email_id": str(email_id)})

    def _attached(self) -> "AppState":
        if self._state is None:
            raise RuntimeError("the outbox isn't attached to an app")
        return self._state


class Pending:
    """The emails a request queued."""

    def __init__(self) -> None:
        self.messages: list[OutgoingEmail] = []

    def queue(self, message: OutgoingEmail) -> None:
        self.messages.append(message)

    def flush(self, outbox: Outbox) -> None:
        messages, self.messages = self.messages, []
        for message in messages:
            try:
                outbox.send(message)
            except Exception:  # an email that can't go doesn't undo what the request did
                _log.exception("an email (%s to %s) couldn't be sent", message.kind, masked_email(message.to))


@contextmanager
def outgoing(outbox: Outbox) -> Generator[Pending]:
    """Queue emails in the block; they go when it ends without an error. Open it outside the write:

    with outgoing(outbox) as mail, writing(database) as s:
        ...
    """
    pending = Pending()
    yield pending
    pending.flush(outbox)
