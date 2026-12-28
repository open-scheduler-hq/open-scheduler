"""The `ics` plugin's texts (M4 spec §12): the messages of its codes, and the words a feed is written with, in English
and German. A language without texts reads English."""

import re
from collections.abc import Mapping
from dataclasses import dataclass

__all__ = ["MESSAGES", "Words", "words"]

MESSAGES: Mapping[str, Mapping[str, str]] = {
    "en": {
        "ics.busy": "Busy",
        "ics.no": "No",
        "ics.plugin.name": "Calendar feeds",
        "ics.plugin.about": "Bookings in other calendars, such as Google Calendar or Outlook.",
        "ics.private": "Private",
        "ics.private_not_allowed": "This server doesn't let calendar feeds include private bookings.",
        "ics.too_many_feeds": "You have {max, number} calendar feeds, the most there may be. Delete one to make "
        "another.",
        "ics.yes": "Yes",
    },
    "de": {
        "ics.busy": "Belegt",
        "ics.no": "Nein",
        "ics.plugin.name": "Kalender-Feeds",
        "ics.plugin.about": "Buchungen in anderen Kalendern, etwa Google Kalender oder Outlook.",
        "ics.private": "Privat",
        "ics.private_not_allowed": "Dieser Server lässt keine privaten Buchungen in Kalender-Feeds zu.",
        "ics.too_many_feeds": "Sie haben {max, number} Kalender-Feeds, mehr sind nicht möglich. Löschen Sie einen, "
        "um einen neuen anzulegen.",
        "ics.yes": "Ja",
    },
}
_DECIMAL_MARKS = {"de": ","}  # by language; a point otherwise


@dataclass(frozen=True, slots=True)
class Words:
    """What a feed says in its language: `busy` for a busy/free feed's events, `private` for a private block without
    a label, `yes` and `no` for a yes/no field, and the decimal mark of numbers."""

    busy: str
    private: str
    yes: str
    no: str
    decimal: str


def words(locale: str) -> Words:
    """The words of `locale`'s language (`de-AT` → `de`), over the English ones."""
    language = re.split(r"[-_]", locale, maxsplit=1)[0].lower()
    texts = {**MESSAGES["en"], **MESSAGES.get(language, {})}
    return Words(
        texts["ics.busy"], texts["ics.private"], texts["ics.yes"], texts["ics.no"], _DECIMAL_MARKS.get(language, ".")
    )
