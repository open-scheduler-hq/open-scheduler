"""The week anchor's first day (M8 part G plan, decision 3): a locale's first weekday from CLDR's table, the same
data as core's `i18n/week-start.ts`."""

import re
from pathlib import Path

import pytest

from open_scheduler.templates.week_start import FIRST_DAYS, LIKELY, first_weekday

CORE_TABLE = Path(__file__).parents[4] / "js" / "core" / "src" / "i18n" / "week-start.ts"


@pytest.mark.parametrize(
    ("locale", "first"),
    [
        ("en", 6),
        ("en-US", 6),
        ("pt-BR", 6),
        ("ja", 6),
        ("ar-EG", 5),
        ("fa", 5),
        ("dv-MV", 4),
        ("de", 0),
        ("de-DE", 0),
        ("de-u-co-phonebk", 0),
        ("de-CH-u-fw-sun", 0),
        ("en-GB", 0),
        ("en_GB", 0),
        ("fr", 0),
        ("es-419", 0),
        ("zh-Hant-TW", 6),
        ("xx-unknown", 0),
        ("", 0),
    ],
)
def test_a_locales_week_starts_on_its_first_day(locale: str, first: int) -> None:
    assert first_weekday(locale) == first


def test_the_regions_are_cores() -> None:
    """Both tables come from CLDR; a change to one without the other fails here."""
    text = CORE_TABLE.read_text(encoding="utf-8")
    weekday = {"SUNDAY": 6, "FRIDAY": 4, "SATURDAY": 5}
    core: dict[str, int] = {}
    for name, day in weekday.items():
        found = re.search(rf"const {name} = \[(.*?)\];", text, re.S)
        assert found, name
        core |= dict.fromkeys(re.findall(r"'([A-Z]{2})'", found.group(1)), day)
    assert core == FIRST_DAYS


def test_likely_regions_are_two_letter_regions() -> None:
    assert len(LIKELY) >= 60
    assert all(
        re.fullmatch(r"[a-z]{2,3}", language) and re.fullmatch(r"[A-Z]{2}", region)
        for language, region in LIKELY.items()
    )
