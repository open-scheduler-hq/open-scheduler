"""Notice texts (M7 spec §2.6): a kind's title and lines in a locale and time zone, from its plugin's messages, with
`{name}` placeholders; dates in the recipient's zone, named in their language. A kind without an English title, or
with a placeholder its values don't offer, stops startup."""

from datetime import UTC, datetime
from typing import Any

import pytest

from open_scheduler.notices.builtin import NoticesPlugin
from open_scheduler.notices.texts import MESSAGES, render
from open_scheduler.plugins import NoticeContext, NoticeDraft, NoticeKind, PluginError, Plugins, hookimpl
from open_scheduler.plugins.declarations import notice_text_key

WHEN = (datetime(2026, 12, 14, 8, tzinfo=UTC), datetime(2026, 12, 14, 9, 30, tzinfo=UTC))
VALUES = {"actor": "Dana", "workspace": "Team", "type": "Leave", "comment": ""}
KINDS = [f"{s}.{w}" for s in ("booking", "series") for w in
         ("requested", "approved", "declined", "cancelled", "booked_for_you", "changed", "deleted")]  # fmt: skip


def built_in(kind: str, locale: str = "en", time_zone: str = "UTC", **values: str) -> Any:
    return render(notice_text_key("notices", kind), MESSAGES, VALUES | values, WHEN, locale, time_zone)


def test_each_built_in_kind_has_a_title_and_lines_in_english_and_german() -> None:
    for kind in KINDS:
        english, german = built_in(kind), built_in(kind, "de")
        assert english.title and german.title and english.title != german.title, kind
        assert english.lines and german.lines, kind
        assert not any("{" in line for line in (*english.lines, *german.lines)), kind


def test_the_english_texts_of_a_request() -> None:
    texts = built_in("booking.requested", comment="Back on Monday")
    assert texts.title == "A booking awaits your approval"
    assert texts.lines == (
        "When: Monday, December 14, 2026, 08:00 – Monday, December 14, 2026, 09:30",
        "What: Leave",
        "By: Dana",
        "Where: Team",
        "Comment: Back on Monday",
    )


def test_times_are_in_the_recipients_zone_and_language() -> None:
    texts = built_in("booking.approved", "de", "Europe/Berlin")
    assert texts.title == "Ihre Buchung wurde genehmigt"
    assert texts.lines[0] == "Wann: Montag, 14. Dezember 2026, 09:00 – Montag, 14. Dezember 2026, 10:30"


def test_a_daylight_saving_change_is_crossed_in_the_zone() -> None:
    when = (datetime(2027, 3, 28, 0, 30, tzinfo=UTC), datetime(2027, 3, 28, 1, 30, tzinfo=UTC))
    texts = render(notice_text_key("notices", "booking.changed"), MESSAGES, {}, when, "en", "Europe/Berlin")
    assert texts.lines[0] == "When: Sunday, March 28, 2027, 01:30 – Sunday, March 28, 2027, 03:30"


def test_an_unknown_locale_or_zone_falls_back_to_english_and_utc() -> None:
    assert built_in("booking.deleted", "fr-CA", "Mars/Olympus") == built_in("booking.deleted")
    assert built_in("booking.deleted", "de-AT").title == built_in("booking.deleted", "de").title


def test_a_title_without_its_value_says_a_neutral_word() -> None:
    """A title keeps no gap where a value is missing (the person deleted, or the reader may no longer see it): a
    person is "someone", a type "booking", capitalized at the title's start; a word the kind's texts give for the value
    (`<key>.missing.<name>`, or under a key its key starts with: a product's, for all its kinds) wins, the nearest
    first; a value with no word stays empty."""
    texts = {
        "en": {"p.k.a.title": "{actor} asked for {type} for {resource}{extra}", "p.k.b.title": "{type} for {resource}"},
        "de": {"p.k.a.title": "{actor} hat {type} für {resource} beantragt{extra}"},
    }
    assert render("p.k.a", texts, {}, WHEN, "en", "UTC").title == "Someone asked for booking for someone"
    assert render("p.k.a", texts, {}, WHEN, "de", "UTC").title == "Jemand hat Buchung für jemand beantragt"
    words = {"p.missing.type": "leave", "p.k.missing.type": "absence", "p.k.b.missing.resource": "a person"}
    given = {"en": {**texts["en"], **words}}
    assert render("p.k.b", given, {}, WHEN, "en", "UTC").title == "Absence for a person"
    vacation = render("p.k.a", given, {"type": "Vacation"}, WHEN, "en", "UTC").title
    assert vacation == "Someone asked for Vacation for someone"
    overdue = built_in("booking.overdue", resource="")
    assert overdue.title == "Overdue: an item, due Monday, December 14, 2026, 09:30"
    assert built_in("booking.overdue", "de", resource="").title.startswith("Überfällig: ein Gegenstand, fällig")


def test_a_line_without_its_value_is_left_out() -> None:
    texts = render(notice_text_key("notices", "booking.cancelled"), MESSAGES, {"actor": "Dana"}, None, "en", "UTC")
    assert texts.lines == ("By: Dana",)
    assert all("{" not in line for line in texts.lines)


def test_a_plugin_kinds_texts_come_from_its_messages() -> None:
    messages = {"en": {"pings.booked.title": "{actor} pinged", "pings.booked.line.1": "Extra: {extra}"},
                "de": {"pings.booked.title": "{actor} hat gepingt"}}  # fmt: skip
    texts = render(
        notice_text_key("pings", "pings.booked"), messages, {"actor": "Dana", "extra": "x"}, None, "de", "UTC"
    )
    assert (texts.title, texts.lines) == ("Dana hat gepingt", ("Extra: x",))


def _make(context: NoticeContext) -> list[NoticeDraft]:
    return []


class Texts:
    OPEN_SCHEDULER_NAME = "texts"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self, messages: dict[str, dict[str, str]], values: tuple[str, ...] = ()) -> None:
        self._messages = messages
        self._values = values

    @hookimpl
    def notice_kinds(self) -> list[NoticeKind]:
        return [NoticeKind("texts.ping", ("booking.created",), _make, values=self._values)]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return self._messages


@pytest.mark.parametrize(
    ("messages", "says"),
    [
        ({}, "no English title"),
        ({"en": {"texts.ping.line.1": "x"}}, "no English title"),
        ({"en": {"texts.ping.title": "{nope} pinged"}}, "{nope}"),
        (
            {"en": {"texts.ping.title": "T", "texts.ping.line.1": "{actor}"}, "de": {"texts.ping.line.1": "{nein}"}},
            "{nein}",
        ),
    ],
)
def test_startup_refuses_a_kind_without_its_texts(messages: dict[str, dict[str, str]], says: str) -> None:
    with pytest.raises(PluginError, match="plugin 'texts'") as refused:
        Plugins([Texts(messages)], load_entry_points=False)
    assert says in str(refused.value)


def test_a_kinds_own_values_may_be_used() -> None:
    Plugins([Texts({"en": {"texts.ping.title": "{extra} {actor}"}}, values=("extra",))], load_entry_points=False)


def test_the_built_in_plugin_passes_the_check() -> None:
    assert NoticesPlugin().messages()["en"]


# --- the zone and day bookings ----------------------------------------------------------------------------------------

BERLIN_DAYS = (datetime(2026, 12, 22, 23, tzinfo=UTC), datetime(2027, 1, 2, 23, tzinfo=UTC))  # Dec 23 – Jan 2, Berlin


def test_without_a_zone_of_their_own_times_are_in_the_workspaces_zone() -> None:
    key = notice_text_key("notices", "booking.requested")
    texts = render(key, MESSAGES, {}, WHEN, "en", None, home_zone="Europe/Berlin")
    assert texts.lines[0] == "When: Monday, December 14, 2026, 09:00 – Monday, December 14, 2026, 10:30"


@pytest.mark.parametrize("time_zone", [None, "UTC", "America/New_York"])
def test_a_day_booking_shows_its_days_in_the_workspaces_zone_the_last_one_included(time_zone: str | None) -> None:
    key = notice_text_key("notices", "booking.requested")
    english = render(key, MESSAGES, {}, BERLIN_DAYS, "en", time_zone, home_zone="Europe/Berlin", whole_days=True)
    german = render(key, MESSAGES, {}, BERLIN_DAYS, "de", time_zone, home_zone="Europe/Berlin", whole_days=True)
    assert english.lines[0] == "When: Wednesday, December 23, 2026 – Saturday, January 2, 2027"
    assert german.lines[0] == "Wann: Mittwoch, 23. Dezember 2026 – Samstag, 2. Januar 2027"


def test_a_half_day_shows_its_times_in_the_workspaces_zone() -> None:
    morning = (datetime(2026, 12, 22, 23, tzinfo=UTC), datetime(2026, 12, 23, 11, tzinfo=UTC))
    key = notice_text_key("notices", "booking.requested")
    texts = render(key, MESSAGES, {}, morning, "en", "UTC", home_zone="Europe/Berlin", whole_days=True)
    assert texts.lines[0] == "When: Wednesday, December 23, 2026, 00:00 – Wednesday, December 23, 2026, 12:00"
