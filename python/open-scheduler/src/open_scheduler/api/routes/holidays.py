"""Holiday regions for a calendar screen (M7 spec §3.5): the countries the `holidays` library knows and, for one of
them, its categories, languages and regions. The same for every tenant: it reads no tenant data."""

from typing import Annotated

from fastapi import Path

from ...engine.holidays import countries, country
from ...errors import NotFound
from ...schemas import HolidayCountryDetail, HolidayCountryOut, HolidayRegionOut
from ..routing import Session, make_router, problems

__all__ = ["holidays"]

holidays = make_router("calendars")

CountryCode = Annotated[str, Path(max_length=8, description="An ISO 3166-1 alpha-2 code, as listed (`DE`).")]


@holidays.get("/holidays/countries", responses=problems())
def list_holiday_countries(s: Session) -> list[HolidayCountryOut]:
    """Every country a calendar's `holidays` may name, by code, sorted. A UI names them in its language with
    `Intl.DisplayNames`."""
    return [HolidayCountryOut(code=code) for code in countries()]


@holidays.get("/holidays/countries/{code}", responses=problems())
def get_holiday_country(s: Session, code: CountryCode) -> HolidayCountryDetail:
    """A country's holiday `categories`, the `languages` its holidays' names come in (BCP 47), and its `regions`, each
    named by the library's name for it (`Bayern`) or else its code. 404 `holidays.unknown_country` for a code the
    library doesn't know (codes are upper case)."""
    found = country(code)
    if found is None:
        raise NotFound(f"no holidays are known for {code!r}", code="holidays.unknown_country", params={"country": code})
    return HolidayCountryDetail(
        code=found.code,
        categories=list(found.categories),
        languages=list(found.languages),
        regions=[HolidayRegionOut(code=sub, name=name) for sub, name in found.regions],
    )
