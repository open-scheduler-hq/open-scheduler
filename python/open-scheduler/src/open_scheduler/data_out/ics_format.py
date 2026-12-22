"""Writing iCalendar (M4 spec §12.5): RFC 5545 with RFC 7986's names. Text is escaped, content lines are folded at 75
octets without splitting a character, and every line ends with CRLF."""

import re
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Literal

__all__ = ["PRODID", "IcsEvent", "calendar", "escape_text", "fold"]

PRODID = "-//Open Scheduler//Open Scheduler//EN"
REFRESH = "PT15M"  # how often a subscriber should fetch again
_CONTROLS = re.compile(r"[\x00-\x08\x0a-\x1f\x7f]")  # not allowed in text (RFC 5545 §3.3.11), except a tab
_BREAKS = re.compile(r"\r\n|[\r\n\x85\u2028\u2029]")  # line breaks, also those `str.splitlines()` breaks at


@dataclass(frozen=True, slots=True)
class IcsEvent:
    """One `VEVENT`. `stamp` is written as `DTSTAMP` and `LAST-MODIFIED`; `start` and `end` are times (written in
    UTC) or dates (`VALUE=DATE`, `end` exclusive); `status` None writes no `STATUS` (a private block's)."""

    uid: str
    stamp: datetime
    sequence: int
    start: date | datetime
    end: date | datetime
    status: Literal["TENTATIVE", "CONFIRMED"] | None
    summary: str
    description: str | None = None
    categories: str | None = None


def escape_text(text: str) -> str:
    """A TEXT value (RFC 5545 §3.3.11): `\\`, `;` and `,` escaped, line breaks (CRLF, CR, LF, and NEL, U+2028 and
    U+2029, at which a reader splitting lines as `str.splitlines()` does would break too) as `\\n`; control characters,
    which text can't hold, are left out, and a lone surrogate, which UTF-8 can't hold, reads `?`."""
    text = text.encode("utf-8", "replace").decode("utf-8")
    text = text.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,")
    return "\\n".join(_CONTROLS.sub("", part) for part in _BREAKS.split(text))


def fold(line: str) -> str:
    """A content line as lines of at most 75 octets, each after the first starting with a space (RFC 5545 §3.1), cut
    only between characters."""
    parts: list[str] = []
    current: list[str] = []
    size, limit = 0, 75
    for char in line:
        width = len(char.encode())
        if size + width > limit:
            parts.append("".join(current))
            current, size, limit = [], 0, 74  # the continuation's space counts
        current.append(char)
        size += width
    parts.append("".join(current))
    return "\r\n ".join(parts)


def _utc(moment: datetime) -> str:
    if moment.tzinfo is None:
        raise ValueError(f"a time without a zone can't be written in UTC: {moment!r}")
    t = moment.astimezone(UTC)
    return f"{t.year:04d}{t.month:02d}{t.day:02d}T{t.hour:02d}{t.minute:02d}{t.second:02d}Z"


def _when(name: str, moment: date | datetime) -> str:
    if isinstance(moment, datetime):
        return f"{name}:{_utc(moment)}"
    return f"{name};VALUE=DATE:{moment.year:04d}{moment.month:02d}{moment.day:02d}"


def _event(event: IcsEvent) -> Iterator[str]:
    yield "BEGIN:VEVENT"
    yield f"UID:{escape_text(event.uid)}"
    yield f"DTSTAMP:{_utc(event.stamp)}"
    yield f"LAST-MODIFIED:{_utc(event.stamp)}"
    yield f"SEQUENCE:{event.sequence}"
    yield _when("DTSTART", event.start)
    yield _when("DTEND", event.end)
    if event.status is not None:
        yield f"STATUS:{event.status}"
    yield "TRANSP:OPAQUE"
    yield f"SUMMARY:{escape_text(event.summary)}"
    if event.description is not None:
        yield f"DESCRIPTION:{escape_text(event.description)}"
    if event.categories is not None:
        yield f"CATEGORIES:{escape_text(event.categories)}"
    yield "END:VEVENT"


def calendar(name: str, events: Iterable[IcsEvent]) -> bytes:
    """A published calendar (`METHOD:PUBLISH`) named `name`, which subscribers fetch every 15 minutes, in UTF-8."""

    def lines() -> Iterator[str]:
        yield "BEGIN:VCALENDAR"
        yield f"PRODID:{PRODID}"
        yield "VERSION:2.0"
        yield "CALSCALE:GREGORIAN"
        yield "METHOD:PUBLISH"
        yield f"NAME:{escape_text(name)}"
        yield f"X-WR-CALNAME:{escape_text(name)}"
        yield f"REFRESH-INTERVAL;VALUE=DURATION:{REFRESH}"
        yield f"X-PUBLISHED-TTL:{REFRESH}"
        for event in events:
            yield from _event(event)
        yield "END:VCALENDAR"

    return "".join(f"{fold(line)}\r\n" for line in lines()).encode()
