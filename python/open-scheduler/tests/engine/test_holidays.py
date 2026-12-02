"""Public holidays from the `holidays` library (spec §3.1, §3.3)."""

from datetime import date

from open_scheduler.engine.calendars import HolidayRegion
from open_scheduler.engine.holidays import holiday_names, match_language, unknown_part

BAVARIA = HolidayRegion("DE", "BY")


def test_names_come_in_the_language_asked_for() -> None:
    assert holiday_names(BAVARIA, 2026, "de")[date(2026, 12, 25)] == "Erster Weihnachtstag"
    assert holiday_names(BAVARIA, 2026, "en_US")[date(2026, 12, 25)] == "Christmas Day"


def test_without_a_language_names_are_in_the_countrys_own() -> None:
    assert holiday_names(BAVARIA, 2026, None)[date(2026, 12, 25)] == "Erster Weihnachtstag"
    assert holiday_names(BAVARIA, 2026, "fr")[date(2026, 12, 25)] == "Erster Weihnachtstag"


def test_only_the_years_dates() -> None:
    names = holiday_names(BAVARIA, 2026, "de")
    assert all(day.year == 2026 for day in names)
    assert date(2026, 8, 15) not in names  # Assumption Day is a catholic holiday, not a public one


def test_categories_add_holidays() -> None:
    names = holiday_names(HolidayRegion("DE", "BY", ("public", "catholic")), 2026, "de")
    assert date(2026, 8, 15) in names


def test_observed_days_can_be_left_out() -> None:
    assert date(2027, 12, 24) in holiday_names(HolidayRegion("US"), 2027, "en_US")  # Christmas Day (observed)
    assert date(2027, 12, 24) not in holiday_names(HolidayRegion("US", observed=False), 2027, "en_US")


def test_unknown_parts_of_a_region() -> None:
    assert unknown_part(BAVARIA) is None
    assert unknown_part(HolidayRegion("ZZ")) == "country"
    assert unknown_part(HolidayRegion("de")) == "country"
    assert unknown_part(HolidayRegion("DE", "XX")) == "subdivision"
    assert unknown_part(HolidayRegion("DE", "Bayern")) == "subdivision"
    assert unknown_part(HolidayRegion("DE", None, ("nonsense",))) == "category"
    assert unknown_part(HolidayRegion("DE", None, ())) == "category"


def test_languages_match_exactly_or_by_their_first_part() -> None:
    assert match_language("DE", "de") == "de"
    assert match_language("DE", "en") == "en_US"
    assert match_language("DE", "en-US") == "en_US"
    assert match_language("DE", "de-AT") == "de"
    assert match_language("DE", "fr") is None
    assert match_language("DE", None) is None
    assert match_language("ZZ", "en") is None
