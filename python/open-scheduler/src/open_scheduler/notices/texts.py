"""Notice texts (M7 spec §2.6): the built-in kinds' English and German texts, and `render`, which fills any kind's
texts for one recipient, in their language and time zone.

A kind's texts are a title and numbered lines under its key (`notice_text_key`): `<key>.title`, `<key>.line.1`, …,
picked key by key for the locale with English as the fallback. Their `{name}` placeholders take the notice's values:
the common ones (`COMMON_VALUES`) and the kind's own. `{start}` and `{end}` are the subject's times, written out in the
recipient's zone (the workspace's for a recipient without one) with the server's date names (`date.*` in `i18n`). A
booking of a whole-day type (`day`, `half_day`) is written in the workspace's zone, as every view shows it; one from
midnight to midnight as its days, the last one included. A line whose values are
missing or empty is left out. A title keeps no gap: a missing value is the word the kind's texts give for it,
`<key>.missing.<name>` or the same under a key its key starts with (a product's, for all its kinds), the nearest first;
else the core's (`MISSING`: "someone" for a person, "booking" for a type); else empty. One that starts the title starts
with a capital. Startup refuses a kind without an English title, or with a placeholder its values don't offer
(`check_texts`).
"""

import string
from collections.abc import Callable, Collection, Mapping
from contextlib import suppress
from datetime import date, datetime, time, timedelta
from functools import partial
from typing import Final
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .. import i18n
from ..plugins.declarations import COMMON_VALUES, RenderedTexts

__all__ = ["MESSAGES", "MISSING", "check_texts", "placeholders", "render"]

_LINES: Final = {
    "en": ("When: {start} – {end}", "What: {type}", "By: {actor}", "Where: {workspace}", "Comment: {comment}"),
    "de": ("Wann: {start} – {end}", "Was: {type}", "Von: {actor}", "Wo: {workspace}", "Kommentar: {comment}"),
}

_ACTED_FOR: Final = {"en": "Acting for: {on_behalf_of}", "de": "In Vertretung für: {on_behalf_of}"}
"""The line after "By:" of the kinds a substitute's action makes (M8 spec §3.3): whom they acted for."""

_WAITS: Final = {"en": "Waiting for: {stage}", "de": "Wartet auf: {stage}"}
"""The line after that of a stage approval: the stage whose approvers are asked now."""

_ACTED: Final = frozenset({"approved", "declined", "stage_approved"})

_TITLES: Final = {
    "en": {
        "booking.requested": "A booking awaits your approval",
        "booking.stage_approved": "A booking was approved at one stage",
        "booking.approved": "Your booking was approved",
        "booking.declined": "Your booking was declined",
        "booking.cancelled": "A booking was cancelled",
        "booking.booked_for_you": "A booking was made for you",
        "booking.changed": "A booking was changed",
        "booking.deleted": "A booking was deleted",
        "booking.overdue": "Overdue: {resource}, due {end}",
        "series.requested": "A repeating booking awaits your approval",
        "series.stage_approved": "A repeating booking was approved at one stage",
        "series.approved": "Your repeating booking was approved",
        "series.declined": "Your repeating booking was declined",
        "series.cancelled": "A repeating booking was cancelled",
        "series.booked_for_you": "A repeating booking was made for you",
        "series.changed": "A repeating booking was changed",
        "series.deleted": "A repeating booking was deleted",
    },
    "de": {
        "booking.requested": "Eine Buchung wartet auf Ihre Genehmigung",
        "booking.stage_approved": "Eine Buchung wurde in einer Stufe genehmigt",
        "booking.approved": "Ihre Buchung wurde genehmigt",
        "booking.declined": "Ihre Buchung wurde abgelehnt",
        "booking.cancelled": "Eine Buchung wurde storniert",
        "booking.booked_for_you": "Für Sie wurde eine Buchung angelegt",
        "booking.changed": "Eine Buchung wurde geändert",
        "booking.deleted": "Eine Buchung wurde gelöscht",
        "booking.overdue": "Überfällig: {resource}, fällig {end}",
        "series.requested": "Eine Serienbuchung wartet auf Ihre Genehmigung",
        "series.stage_approved": "Eine Serienbuchung wurde in einer Stufe genehmigt",
        "series.approved": "Ihre Serienbuchung wurde genehmigt",
        "series.declined": "Ihre Serienbuchung wurde abgelehnt",
        "series.cancelled": "Eine Serienbuchung wurde storniert",
        "series.booked_for_you": "Für Sie wurde eine Serienbuchung angelegt",
        "series.changed": "Eine Serienbuchung wurde geändert",
        "series.deleted": "Eine Serienbuchung wurde gelöscht",
    },
}


MISSING: Final[Mapping[str, Mapping[str, str]]] = {
    "en": {"actor": "someone", "resource": "someone", "type": "booking"},
    "de": {"actor": "jemand", "resource": "jemand", "type": "Buchung"},
}
"""A title's word for a value it lacks, when the kind's texts give none: a person's, a type's."""

_OVERDUE_ITEM: Final = {"en": "an item", "de": "ein Gegenstand"}
"""What an overdue loan's title says of its resources when it can't name them: a thing, not a person."""


_PLUGIN: Final = {
    "en": ("Booking notifications", "Tells people about bookings: requested, approved, changed, cancelled, overdue."),
    "de": (
        "Benachrichtigungen zu Buchungen",
        "Informiert über Buchungen: angefragt, genehmigt, geändert, storniert, überfällig.",
    ),
}
"""What the plugin is called and what it is for, as an admin's list of plugins shows them."""


def _built_in() -> dict[str, dict[str, str]]:
    messages: dict[str, dict[str, str]] = {}
    for locale, titles in _TITLES.items():
        texts = messages.setdefault(locale, {})
        texts["notices.plugin.name"], texts["notices.plugin.about"] = _PLUGIN[locale]
        texts["notices.booking.overdue.missing.resource"] = _OVERDUE_ITEM[locale]
        for kind, title in titles.items():
            texts[f"notices.{kind}.title"] = title
            lines = list(_LINES[locale])
            if kind.split(".", 1)[1] in _ACTED:
                lines.insert(3, _ACTED_FOR[locale])  # after "By:"
            if kind.endswith(".stage_approved"):
                lines.insert(4, _WAITS[locale])
            for n, line in enumerate(lines, 1):
                texts[f"notices.{kind}.line.{n}"] = line
    return messages


MESSAGES: Final[Mapping[str, Mapping[str, str]]] = _built_in()
"""The built-in plugin `notices`'s messages: its name, and its kinds' texts, in English and German."""


def placeholders(text: str) -> set[str]:
    """The names of `text`'s `{name}` placeholders. Raises `ValueError` for a text `str.format` can't read."""
    return {name for _, name, _, _ in string.Formatter().parse(text) if name is not None}


def _date(when: datetime, zone: ZoneInfo, words: Mapping[str, str]) -> str:
    local = when.astimezone(zone)
    return words["date.format"].format(
        weekday=words[f"date.weekday.{local.weekday()}"],
        month=words[f"date.month.{local.month}"],
        day=local.day,
        year=local.year,
        time=f"{local.hour:02}:{local.minute:02}",
    )


def _day(day: date, words: Mapping[str, str]) -> str:
    return words["date.day_format"].format(
        weekday=words[f"date.weekday.{day.weekday()}"],
        month=words[f"date.month.{day.month}"],
        day=day.day,
        year=day.year,
    )


def _zone(time_zone: str) -> ZoneInfo:
    try:
        return ZoneInfo(time_zone)
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def _when(
    when: tuple[datetime, datetime], zone: ZoneInfo, words: Mapping[str, str], whole_days: bool
) -> tuple[str, str]:
    """`{start}` and `{end}`: the days, the last one included, when `whole_days` and both are midnights in `zone`;
    else the times."""
    start, end = (moment.astimezone(zone) for moment in when)
    if whole_days and start.time() == time(0) and end.time() == time(0) and end > start:
        return _day(start.date(), words), _day(end.date() - timedelta(days=1), words)
    return _date(start, zone, words), _date(end, zone, words)


def render(
    key: str,
    messages: Mapping[str, Mapping[str, str]],
    values: Mapping[str, str],
    when: tuple[datetime, datetime] | None,
    locale: str,
    time_zone: str | None,
    *,
    home_zone: str = "UTC",
    whole_days: bool = False,
    dates: Collection[str] = (),
) -> RenderedTexts:
    """The kind's texts under `key` in `messages` (a plugin's, by locale) for `locale` and `time_zone`, filled from
    `values` and the subject's times `when`. An unknown locale falls back to English, an unknown zone to UTC.

    `home_zone`: the workspace's zone, for a recipient without one (`time_zone` None). `whole_days`: the subject's
    type is a whole-day one, so its times are in `home_zone` whatever the recipient's, and a booking from midnight to
    midnight shows its days. `dates`: the values that hold an ISO date, written out as a day (as they are if they
    aren't one)."""
    texts = i18n.pick(messages, locale)
    filled = {name: value for name, value in values.items() if value}
    for name in dates:
        with suppress(ValueError):
            filled[name] = _day(date.fromisoformat(filled.get(name, "")), i18n.messages(locale))
    if when is not None:
        zone = _zone(home_zone if whole_days or time_zone is None else time_zone)
        filled["start"], filled["end"] = _when(when, zone, i18n.messages(locale), whole_days)
    title = _title(texts.get(f"{key}.title", ""), filled, partial(_missing, texts, key, locale))
    numbered = sorted(
        (int(name.rsplit(".", 1)[1]), text)
        for name, text in texts.items()
        if name.startswith(f"{key}.line.") and name.rsplit(".", 1)[1].isdigit()
    )
    lines = tuple(text.format_map(filled) for _, text in numbered if placeholders(text) <= filled.keys())
    return RenderedTexts(title, lines)


def _title(text: str, filled: Mapping[str, str], missing: Callable[[str], str]) -> str:
    """`text` filled from `filled`, a missing value by its word (`missing`); capitalized when one starts it."""
    title = string.Formatter().vformat(text, (), _Missing(filled, missing))
    first = next(iter(string.Formatter().parse(text)), None)
    if first is not None and first[0] == "" and first[1] is not None and first[1] not in filled:
        return title[:1].upper() + title[1:]
    return title


def _missing(texts: Mapping[str, str], key: str, locale: str, name: str) -> str:
    """The word for the missing value `name` in the title of the kind under `key` (the module's rule)."""
    parts = key.split(".")
    for end in range(len(parts), 0, -1):
        found = texts.get(f"{'.'.join(parts[:end])}.missing.{name}")
        if found:
            return found
    return i18n.pick(MISSING, locale).get(name, "")


class _Missing(dict[str, str]):
    def __init__(self, filled: Mapping[str, str], missing: Callable[[str], str]) -> None:
        super().__init__(filled)
        self._missing = missing

    def __missing__(self, key: str) -> str:
        return self._missing(key)


def check_texts(
    plugin: str, kind: str, key: str, messages: Mapping[str, Mapping[str, str]], values: Collection[str]
) -> str | None:
    """What is wrong with the texts of `plugin`'s notice kind `kind` under `key`, or None: an English title is
    needed, and every placeholder must be one of the common values or the kind's own `values`."""
    if f"{key}.title" not in messages.get("en", {}):
        return f"its notice kind {kind!r} has no English title ({key}.title in its messages)"
    allowed = {*COMMON_VALUES, *values}
    for locale, texts in messages.items():
        for name, text in texts.items():
            if name != f"{key}.title" and not name.startswith(f"{key}.line."):
                continue
            try:
                unknown = placeholders(text) - allowed
            except ValueError:
                return f"the text {name!r} in {locale!r} isn't one str.format can read"
            if unknown:
                shown = ", ".join(f"{{{u}}}" for u in sorted(unknown))
                return f"the text {name!r} in {locale!r} uses {shown}, which the kind {kind!r} doesn't offer"
    return None
