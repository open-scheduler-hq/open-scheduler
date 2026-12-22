"""Domain names as the app compares and sends them: an organization's auto-join domains, a provider's `email_domains`
and an email's envelope. IDNA 2008 (the `idna` package, without UTS #46's mapping), so `ß` and `ς` stay letters of
their own: `straße.de` is `xn--strae-oqa.de`, a domain apart from `strasse.de`, which IDNA 2003 (Python's own `idna`
codec) would make it."""

import re
import unicodedata
from typing import Final

import idna

__all__ = ["ascii_domain", "email_domain", "envelope_domain", "same_domain"]

_LABEL: Final = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


def ascii_domain(value: str) -> str | None:
    """The domain name as it's compared: lowercase, its labels IDNA 2008's A-labels (`xn--…`) where they aren't
    ASCII, letters, digits and hyphens, at least one dot; None for anything else (a URL, an address, a single label,
    a wildcard, a character IDNA 2008 doesn't allow)."""
    if not value or value != value.strip():
        return None
    try:
        encoded = idna.encode(unicodedata.normalize("NFC", value.lower()), uts46=False).decode("ascii")
    except (idna.IDNAError, UnicodeError):
        return None
    labels = encoded.split(".")
    if len(labels) < 2 or len(encoded) > 253 or not all(_LABEL.fullmatch(label) for label in labels):
        return None
    return encoded


def envelope_domain(domain: str) -> str | None:
    """An address's domain as an email's envelope gives it: an ASCII one as it is (`localhost` and an address literal
    such as `[192.0.2.1]` included), any other with its labels IDNA 2008's A-labels; None when IDNA 2008 doesn't allow
    it."""
    if domain.isascii():
        return domain
    try:
        return idna.encode(unicodedata.normalize("NFC", domain.lower()), uts46=False).decode("ascii")
    except (idna.IDNAError, UnicodeError):
        return None


def email_domain(email: str) -> str | None:
    """The domain of an address as `ascii_domain` gives it; None when there's none or it isn't a domain name."""
    _, at_sign, domain = email.rpartition("@")
    return ascii_domain(domain) if at_sign else None


def same_domain(first: str, second: str) -> bool:
    """Whether two addresses are at one domain: equal as `email_domain` gives them (an ASCII domain that isn't a
    domain name, such as `localhost`, compared in lowercase). Two addresses whose keys match may still differ here:
    the key casefolds, so `straße.de` and `strasse.de` share one."""
    domain = _comparable(first)
    return domain is not None and domain == _comparable(second)


def _comparable(email: str) -> str | None:
    _, at_sign, domain = email.rpartition("@")
    if not at_sign or not domain:
        return None
    return ascii_domain(domain) or (domain.lower() if domain.isascii() else None)
