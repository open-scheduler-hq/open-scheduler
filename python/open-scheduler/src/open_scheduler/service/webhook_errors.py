"""Why an attempt at a webhook delivery failed without a usable answer (M3 spec §7.5): a code with its values, for a UI
to say it in the reader's language, and the English text the attempts' log keeps. The log holds only the text, so
`code_of` reads the code and the values back from it: the attempts logged before there were codes have theirs too."""

import re
from collections.abc import Mapping
from typing import Any, Final

__all__ = ["code_of", "text_of"]

_TEXTS: Final[Mapping[str, str]] = {
    "webhook.unresolved": "the host name doesn't resolve",
    "webhook.not_public": "the host has an address that isn't public",
    "webhook.redirect": "redirects aren't followed",
    "webhook.timeout": "no answer within {seconds} seconds",
    "webhook.no_answer": "the receiver closed the connection without answering",
    "webhook.certificate": "the certificate was refused: {reason}",
    "webhook.tls": "TLS failed: {reason}",
    "webhook.refused": "the connection was refused",
    "webhook.not_http": "the answer isn't HTTP",
    "webhook.connection": "the connection failed: {reason}",
}
"""A text says its values where `{seconds}` (a number) and `{reason}` (the system's own words, in English) stand. A text
changed here leaves the attempts logged with the old one without a code, which a UI then shows as they are."""


def _pattern(text: str) -> re.Pattern[str]:
    written = re.escape(text).replace(r"\{seconds\}", r"(?P<seconds>\d{1,9}(?:\.\d+)?(?:e[+-]\d\d)?)")
    return re.compile(written.replace(r"\{reason\}", "(?P<reason>.*)"), re.DOTALL)


_PATTERNS: Final = {code: _pattern(text) for code, text in _TEXTS.items()}


def text_of(code: str, *, seconds: float | None = None, reason: str | None = None) -> str:
    said = "" if seconds is None else f"{seconds:g}"
    return _TEXTS[code].format(seconds=said, reason=reason)


def code_of(text: str | None) -> tuple[str | None, dict[str, Any]]:
    """The code and the values `text` was written from; None and no values for no text, or for one from nowhere here."""
    for code, pattern in _PATTERNS.items():
        found = None if text is None else pattern.fullmatch(text)
        if found is None:
            continue
        values: dict[str, Any] = found.groupdict()
        if "seconds" in values:
            seconds = float(values["seconds"])
            values["seconds"] = int(seconds) if seconds.is_integer() else seconds
        return code, values
    return None, {}
