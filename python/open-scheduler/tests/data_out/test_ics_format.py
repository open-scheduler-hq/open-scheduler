"""Writing iCalendar (M4 spec §12.5): RFC 5545 with RFC 7986's names, read back by `icalendar`; text escaped, lines of
at most 75 octets folded without splitting a character, every line ending with CRLF."""

from dataclasses import replace
from datetime import UTC, date, datetime, timedelta, timezone

import icalendar
import pytest
from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.data_out.ics_format import IcsEvent, calendar, escape_text, fold

BERLIN_WINTER = timezone(timedelta(hours=1))
SHIFT = IcsEvent(
    uid="0193b7c2-0000-7000-8000-000000000001@open-scheduler",
    stamp=datetime(2026, 12, 3, 8, 15, 30, tzinfo=UTC),
    sequence=3,
    start=datetime(2026, 12, 14, 9, 0, tzinfo=BERLIN_WINTER),
    end=datetime(2026, 12, 14, 17, 30, tzinfo=BERLIN_WINTER),
    status="CONFIRMED",
    summary="Shift: Microscope, Camera",
    description="Bring the slides\nProject: P-1",
    categories="Shift",
)
LEAVE = IcsEvent(
    uid="0193b7c2-0000-7000-8000-000000000002@open-scheduler",
    stamp=datetime(2026, 12, 1, 12, 0, tzinfo=UTC),
    sequence=1,
    start=date(2026, 12, 21),
    end=date(2026, 12, 24),
    status="TENTATIVE",
    summary="Busy",
)


def parsed(data: bytes) -> icalendar.Calendar:
    return icalendar.Calendar.from_ical(data)


def test_icalendar_reads_back_every_property() -> None:
    feed = parsed(calendar("Alice's lab", [SHIFT, LEAVE]))
    assert {key: str(feed[key]) for key in ("PRODID", "VERSION", "CALSCALE", "METHOD", "NAME", "X-WR-CALNAME")} == {
        "PRODID": "-//Open Scheduler//Open Scheduler//EN",
        "VERSION": "2.0",
        "CALSCALE": "GREGORIAN",
        "METHOD": "PUBLISH",
        "NAME": "Alice's lab",
        "X-WR-CALNAME": "Alice's lab",
    }
    assert feed.refresh_interval == timedelta(minutes=15)
    assert str(feed["X-PUBLISHED-TTL"]) == "PT15M"
    shift, leave = feed.events
    assert shift.uid == SHIFT.uid
    assert SHIFT.stamp == shift.DTSTAMP
    assert SHIFT.stamp == shift.LAST_MODIFIED
    assert shift.sequence == 3
    assert (
        datetime(2026, 12, 14, 8, 0, tzinfo=UTC),
        datetime(2026, 12, 14, 16, 30, tzinfo=UTC),
    ) == (shift.DTSTART, shift.DTEND)
    assert (str(shift["STATUS"]), str(shift["TRANSP"])) == ("CONFIRMED", "OPAQUE")
    assert (str(shift["SUMMARY"]), str(shift["DESCRIPTION"])) == (SHIFT.summary, SHIFT.description)
    assert shift.categories == ["Shift"]
    assert (date(2026, 12, 21), date(2026, 12, 24)) == (leave.DTSTART, leave.DTEND)
    assert (str(leave["STATUS"]), str(leave["SUMMARY"])) == ("TENTATIVE", "Busy")
    assert "DESCRIPTION" not in leave and "CATEGORIES" not in leave


def test_times_are_utc_and_dates_are_dates() -> None:
    lines = calendar("Lab", [SHIFT, LEAVE]).decode().split("\r\n")
    assert "DTSTART:20261214T080000Z" in lines
    assert "DTEND:20261214T163000Z" in lines
    assert "DTSTAMP:20261203T081530Z" in lines
    assert "DTSTART;VALUE=DATE:20261221" in lines
    assert "DTEND;VALUE=DATE:20261224" in lines
    assert "REFRESH-INTERVAL;VALUE=DURATION:PT15M" in lines


def test_an_event_without_a_status_has_no_status_line() -> None:
    """A private block's status isn't the owner's to know (M4 spec §12.5): its event says none."""
    body = calendar("Lab", [replace(SHIFT, status=None)])
    assert b"STATUS" not in body
    [event] = icalendar.Calendar.from_ical(body).events
    assert event.status == ""


def test_early_years_are_written_with_four_digits() -> None:
    old = IcsEvent(
        uid="old",
        stamp=datetime(999, 1, 2, 3, 4, 5, tzinfo=UTC),
        sequence=0,
        start=date(999, 1, 2),
        end=date(999, 1, 3),
        status="CONFIRMED",
        summary="Old",
    )
    lines = calendar("Lab", [old]).decode().split("\r\n")
    assert "DTSTAMP:09990102T030405Z" in lines
    assert "DTSTART;VALUE=DATE:09990102" in lines


def test_a_time_without_a_zone_is_refused() -> None:
    naive = IcsEvent(
        uid="x",
        stamp=datetime(2026, 12, 1),
        sequence=0,
        start=date(2026, 12, 1),
        end=date(2026, 12, 2),
        status="CONFIRMED",
        summary="x",
    )
    with pytest.raises(ValueError, match="zone"):
        calendar("Lab", [naive])


def test_text_is_escaped_and_reads_back() -> None:
    text = 'a\\b; c, d\r\ne\rf\ng: "h"'
    assert escape_text(text) == 'a\\\\b\\; c\\, d\\ne\\nf\\ng: "h"'
    event = parsed(calendar("x", [replace(SHIFT, summary=text, description=text)])).events[0]
    assert str(event["SUMMARY"]) == str(event["DESCRIPTION"]) == 'a\\b; c, d\ne\nf\ng: "h"'


def test_control_characters_are_left_out_and_a_lone_surrogate_does_no_harm() -> None:
    assert escape_text("a\x00b\x1bc\x7fd\te") == "abcd\te"  # a tab is allowed in text
    assert escape_text("x\ud800y") == "x?y"
    calendar("x", [replace(SHIFT, summary="x\ud800y")])


def test_unicode_line_breaks_are_written_as_line_breaks() -> None:
    """A reader that splits lines as Python's `str.splitlines()` does breaks at U+0085, U+2028 and U+2029 too: they're
    written as `\\n`, so no text starts a property of its own."""
    text = "x\u2028ATTENDEE:mailto:evil@example.org\u2029END:VEVENT\x85BEGIN:VEVENT"
    assert escape_text(text) == "x\\nATTENDEE:mailto:evil@example.org\\nEND:VEVENT\\nBEGIN:VEVENT"
    body = calendar("L\u2028X-EVIL:1", [replace(SHIFT, summary=text, description=text)]).decode()
    assert body.splitlines() == body.split("\r\n")[:-1]
    assert str(parsed(body.encode()).events[0]["SUMMARY"]) == text.replace("\u2028", "\n").replace(
        "\u2029", "\n"
    ).replace("\x85", "\n")


def test_every_line_ends_with_crlf_and_has_at_most_75_octets() -> None:
    long = "Ä" * 100 + " 😀 " + "漢字" * 40
    data = calendar(long, [replace(SHIFT, description=long)])
    assert data.endswith(b"END:VCALENDAR\r\n")
    assert b"\n" not in data.replace(b"\r\n", b"")
    assert b"\r" not in data.replace(b"\r\n", b"")
    lines = data.split(b"\r\n")[:-1]
    assert max(len(line) for line in lines) <= 75
    assert any(len(line) > 70 for line in lines)  # long lines were folded, not avoided
    assert str(parsed(data).events[0]["DESCRIPTION"]) == long


def test_a_continuation_line_counts_its_space() -> None:
    assert [len(part) for part in fold("x" * 200).split("\r\n")] == [75, 75, 52]  # " " and 74, then " " and 51
    assert fold("x" * 75) == "x" * 75
    # 3 octets each: 25 characters, then " " and 24, then " " and the last one
    assert [len(part.encode()) for part in fold("漢" * 50).split("\r\n")] == [75, 73, 4]


@given(st.text(st.characters(exclude_categories=("Cs",), exclude_characters="\r\n"), max_size=300))
def test_folding_keeps_the_line_and_never_splits_a_character(text: str) -> None:
    """A content line holds no line break (escaping turned them into `\\n`), so unfolding can't be confused."""
    line = f"DESCRIPTION:{text}"
    folded = fold(line)
    assert folded.replace("\r\n ", "") == line
    pieces = folded.encode().split(b"\r\n ")
    assert len(pieces[0]) <= 75
    assert all(1 + len(piece) <= 75 for piece in pieces[1:])
    assert all(piece.decode() for piece in pieces[1:])  # each piece is whole characters
    assert all(piece for piece in pieces[1:])  # no empty continuation


@given(st.text(st.sampled_from("äöüß😀漢字é́a,;\\\n"), max_size=120))
def test_escaped_text_reads_back(text: str) -> None:
    event = replace(SHIFT, summary=text or "x", description=text or "x")
    read = parsed(calendar("x", [event])).events[0]
    assert str(read["DESCRIPTION"]) == (text or "x")
