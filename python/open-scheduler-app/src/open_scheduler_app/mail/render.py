"""Rendering an email and building its message.

Each kind's texts are `<kind>.subject`, `.intro`, `.action` (a button's label, when it has a link) and `.outro` in
`messages/<locale>.json`, with `{name}` filled from the message's values and `{instance}` the installation's name; a
`notice` brings its own title and lines, and a `visitor` its action too. One Jinja2 layout renders HTML (autoescaped)
and one plain text. Headers never hold a control character: nothing a user or a provider typed can add one."""

import json
import re
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from email import policy
from email.headerregistry import Address
from email.message import EmailMessage
from email.utils import format_datetime, parseaddr
from functools import cache
from importlib import resources
from typing import Final

from jinja2 import Environment, StrictUndefined, Template

from open_scheduler.i18n import pick

from ..domains import envelope_domain
from ..outbox import OutgoingEmail

__all__ = ["Rendered", "build", "clean_header_text", "envelope_address", "render", "required_texts"]

_LOCALES: Final = ("en", "de")
_PLACEHOLDER: Final = re.compile(r"\{([a-z_]+)\}")
_HEADER_CONTROLS: Final = re.compile("[\x00-\x1f\x7f-\x9f  ]")
_MAX_HEADER: Final = 200


@dataclass(frozen=True)
class Rendered:
    subject: str
    text: str
    html: str


def required_texts(kind: str) -> tuple[str, ...]:
    """The texts `kind` needs in every language's file."""
    layout = ("layout.footer", "layout.link_hint")
    if kind == "notice":
        return ("notice.action", "notice.outro", "notice.settings", *layout)
    if kind == "visitor":
        return ("visitor.outro", *layout)
    if kind == "smtp_test":
        return ("smtp_test.subject", "smtp_test.intro", "smtp_test.outro", "layout.footer")
    return tuple(f"{kind}.{part}" for part in ("subject", "intro", "action", "outro")) + layout


@cache
def _messages() -> dict[str, dict[str, str]]:
    folder = resources.files(__package__ or "open_scheduler_app.mail").joinpath("messages")
    return {locale: json.loads(folder.joinpath(f"{locale}.json").read_text(encoding="utf-8")) for locale in _LOCALES}


def _environment(*, autoescape: bool) -> Environment:
    return Environment(
        autoescape=autoescape,
        undefined=StrictUndefined,
        trim_blocks=True,
        lstrip_blocks=True,
        keep_trailing_newline=True,
    )


@cache
def _templates() -> tuple[Template, Template]:
    """The layout as HTML, autoescaped, and as plain text, which is never shown as HTML."""
    folder = resources.files(__package__ or "open_scheduler_app.mail").joinpath("templates")
    html = _environment(autoescape=True).from_string(folder.joinpath("layout.html").read_text(encoding="utf-8"))
    text = _environment(autoescape=False).from_string(folder.joinpath("layout.txt").read_text(encoding="utf-8"))
    return html, text


def _fill(kind: str, template: str, values: Mapping[str, str]) -> str:
    """`template` with each `{name}` replaced by its value, in one pass: a value is never read as a placeholder."""

    def value(match: re.Match[str]) -> str:
        name = match.group(1)
        if name not in values:
            raise ValueError(f"the email {kind!r} needs the value {name!r}")
        return values[name]

    return _PLACEHOLDER.sub(value, template)


def render(message: OutgoingEmail, *, instance_name: str, fallback_locale: str | None) -> Rendered:
    """The email in the recipient's language (`message.locale`), else `fallback_locale` (their organization's), else
    English. ValueError when a text needs a value the message lacks."""
    locale = message.locale or fallback_locale or "en"
    texts = pick(_messages(), locale)
    language = next((tag for tag in reversed(_LOCALES) if locale.lower().split("-")[0] == tag), "en")
    values = {**message.values, "instance": instance_name}
    kind = message.kind

    def text(key: str) -> str:
        return _fill(kind, texts[key], values)

    link = values.get("link")
    settings_link: str | None = None
    if kind in ("notice", "visitor"):
        subject = clean_header_text(_fill(kind, "{title}", values))
        title = values["title"]
        paragraphs = [line for line in values.get("lines", "").split("\n") if line]
        action = text("notice.action") if kind == "notice" else _fill(kind, "{action}", {"action": "", **values})
        settings_link = values["settings_link"] if kind == "notice" else None
    else:
        subject = clean_header_text(text(f"{kind}.subject"))
        title = subject
        paragraphs = [text(f"{kind}.intro")]
        action = text(f"{kind}.action") if link is not None else ""
    context = {
        "lang": language,
        "subject": subject,
        "title": title,
        "paragraphs": paragraphs,
        "link": link,
        "action": action,
        "link_hint": text("layout.link_hint") if link is not None else "",
        "outro": text(f"{kind}.outro"),
        "settings_link": settings_link,
        "settings_label": text("notice.settings") if settings_link is not None else "",
        "footer": text("layout.footer"),
    }
    html, plain = _templates()
    return Rendered(subject=subject, text=plain.render(context), html=html.render(context))


def clean_header_text(value: str, *, limit: int = _MAX_HEADER) -> str:
    """`value` with every control character (C0, DEL, C1, U+2028, U+2029) a space, cut to `limit` characters."""
    return _HEADER_CONTROLS.sub(" ", value)[:limit]


def envelope_address(address: str) -> tuple[str, bool]:
    """The address with its domain IDNA-encoded (IDNA 2008: `fußball.de` is `xn--fuball-cta.de`, never
    `fussball.de`, another domain), and whether its local part needs the server's `SMTPUTF8`; ValueError when it
    isn't an address."""
    local, at, domain = address.rpartition("@")
    if not at or not local or not domain:
        raise ValueError("not an email address")
    encoded = envelope_domain(domain)
    if encoded is None:
        raise ValueError("the email address's domain can't be encoded")
    return f"{local}@{encoded}", not local.isascii()


def _address(display_name: str | None, address: str) -> Address:
    envelope, _ = envelope_address(address)
    local, _, domain = envelope.rpartition("@")
    return Address(display_name=clean_header_text(display_name or ""), username=local, domain=domain)


def build(
    rendered: Rendered,
    *,
    to: str,
    to_name: str | None,
    sender: str,
    local_hostname: str,
    message_id: uuid.UUID | None = None,
    headers: Mapping[str, str] | None = None,
) -> EmailMessage:
    """The message to send: `From` the setting, `To` the recipient, `Subject`, `Date`, a `Message-ID` at
    `local_hostname` (made of `message_id`, so that an email sent again is known as the same one, or a new one),
    `Auto-Submitted`, any `headers`, and text then HTML as `multipart/alternative` in UTF-8. A non-ASCII local part
    makes it `SMTPUTF8`."""
    _, needs_utf8 = envelope_address(to)
    message = EmailMessage(policy=policy.SMTPUTF8 if needs_utf8 else policy.SMTP)
    sender_name, sender_address = parseaddr(sender)
    message["From"] = _address(sender_name or None, sender_address)
    recipient = _address(to_name, to)
    # Without a display name the address goes in angle brackets: `To: <user@example.com>`.
    message["To"] = recipient if recipient.display_name else f"<{recipient.addr_spec}>"
    message["Subject"] = clean_header_text(rendered.subject)
    message["Date"] = format_datetime(datetime.now(UTC))
    message["Message-ID"] = f"<{(message_id or uuid.uuid4()).hex}@{local_hostname}>"
    message["Auto-Submitted"] = "auto-generated"
    for name, value in (headers or {}).items():
        message[name] = clean_header_text(value, limit=998)
    message.set_content(rendered.text, charset="utf-8")
    message.add_alternative(rendered.html, subtype="html", charset="utf-8")
    return message
