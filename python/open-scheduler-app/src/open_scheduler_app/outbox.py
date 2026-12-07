"""Emails (part C plan, decision 11). A request queues them and they go after its transaction commits, so an email
never tells of something that was rolled back, and sending never holds the database's write lock. Without SMTP
(this part), the outbox logs that an email wasn't sent, naming its kind and a masked address, never what it holds."""

import logging
from collections.abc import Generator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Final, Protocol

__all__ = ["LoggingOutbox", "Outbox", "OutgoingEmail", "Pending", "masked_email", "outgoing"]

_log: Final = logging.getLogger("open_scheduler_app.outbox")


def masked_email(address: str) -> str:
    """`a…@example.com`: enough to tell which account, too little to read the address."""
    local, _, domain = address.rpartition("@")
    return f"{local[:1]}…@{domain}" if local else "…"


@dataclass(frozen=True)
class OutgoingEmail:
    """An email to send: its `kind` (the template part E renders), the stored address `to`, the recipient's locale,
    and the `values` it fills in (links with codes among them). Its `repr` shows neither the address nor a value."""

    kind: str
    to: str
    values: Mapping[str, str] = field(default_factory=dict[str, str])
    locale: str | None = None

    def __repr__(self) -> str:
        return f"OutgoingEmail(kind={self.kind!r}, to={masked_email(self.to)!r}, values={sorted(self.values)})"


class Outbox(Protocol):
    def send(self, message: OutgoingEmail) -> None: ...


class LoggingOutbox:
    """The outbox without SMTP."""

    def send(self, message: OutgoingEmail) -> None:
        _log.info("email not sent (no SMTP): %s to %s", message.kind, masked_email(message.to))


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
