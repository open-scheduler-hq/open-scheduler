"""Texts in more than one language (M4 spec §9).

The server's own texts, the ones it writes into what it serves (CSV headers, status names, the feeds' "Busy"), live in
`en.json` and `de.json` here, with `{name}` placeholders only; ICU's plural and select forms are for the UI. `pick` is
the fallback that serves them and the plugins' messages alike: a locale's texts, key by key, else its language's, else
English.
"""

import json
from collections.abc import Mapping
from functools import cache
from importlib import resources
from typing import Final

__all__ = ["LOCALES", "messages", "pick", "text"]

LOCALES: Final = ("en", "de")
"""The languages the server's own texts come in; English is the fallback."""


def pick(by_locale: Mapping[str, Mapping[str, str]], locale: str) -> dict[str, str]:
    """The texts for `locale`, key by key: English, then the locale's language over it, then each longer tag over that
    (for `de-AT`: `en`, `de`, `de-at`). Keys of `by_locale` are lowercase; `locale` may be in any case."""
    picked = dict(by_locale.get("en", {}))
    subtags = locale.lower().split("-")
    for end in range(1, len(subtags) + 1):
        tag = "-".join(subtags[:end])
        if tag != "en":
            picked.update(by_locale.get(tag, {}))
    return picked


@cache
def _files() -> dict[str, dict[str, str]]:
    folder = resources.files(__name__)
    return {locale: json.loads(folder.joinpath(f"{locale}.json").read_text(encoding="utf-8")) for locale in LOCALES}


def messages(locale: str) -> dict[str, str]:
    """The server's own texts for `locale`, falling back key by key to English."""
    return pick(_files(), locale)


def text(key: str, locale: str, **params: object) -> str:
    """The server's text `key` for `locale`, its `{name}` placeholders filled from `params`. An unknown key, or a
    placeholder without a value, raises `KeyError`."""
    return messages(locale)[key].format_map(params)
