"""Public holidays from the open-source `holidays` library (MIT), cached in the process (spec §3.1, §3.3, §8.4).

The library picks the server's locale when it isn't given a language, so every lookup names one: the language asked
for if the country has it, otherwise the country's own.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date
from functools import lru_cache
from types import MappingProxyType
from typing import Literal

import holidays as library

__all__ = [
    "HolidayCountry",
    "HolidayRegion",
    "countries",
    "country",
    "holiday_names",
    "match_language",
    "unknown_part",
]

_NO_HOLIDAYS: Mapping[date, str] = MappingProxyType({})


@dataclass(frozen=True, slots=True)
class HolidayRegion:
    """A country (ISO 3166-1 alpha-2), optionally a subdivision, the library's categories, and observed days."""

    country: str
    subdivision: str | None = None
    categories: tuple[str, ...] = ("public",)
    observed: bool = True


@dataclass(frozen=True, slots=True)
class HolidayCountry:
    """What a calendar screen offers for a country (M7 spec §3.5): its categories, its languages as BCP 47 tags
    (`en-US`), and its regions as (code, name) pairs, named by the library's first alias for the code that is longer
    than three characters (`Bayern`, `British Columbia`: the library's names, not always in the country's language),
    else by the code itself."""

    code: str
    categories: tuple[str, ...]
    languages: tuple[str, ...]
    regions: tuple[tuple[str, str], ...]


@lru_cache(maxsize=1)
def countries() -> tuple[str, ...]:
    """The ISO 3166-1 alpha-2 codes of the countries the library knows, sorted; read once per process."""
    return tuple(sorted(library.list_supported_countries(include_aliases=False)))


@lru_cache(maxsize=256)
def country(code: str) -> HolidayCountry | None:
    """The country `code` (exactly as listed: `DE`, not `de`), or None for one the library doesn't know."""
    if code not in countries():
        return None
    entity = _entity(code)
    if entity is None:
        return None
    aliases: dict[str, str] = getattr(entity, "subdivisions_aliases", None) or {}
    names: dict[str, str] = {}
    for alias, subdivision in aliases.items():
        if len(alias) > 3:
            names.setdefault(subdivision, alias)
    return HolidayCountry(
        code=code,
        categories=tuple(sorted(entity.supported_categories)),
        languages=tuple(language.replace("_", "-") for language in entity.supported_languages),
        regions=tuple((sub, names.get(sub, sub)) for sub in entity.subdivisions),
    )


def holiday_names(region: HolidayRegion, year: int, language: str | None) -> Mapping[date, str]:
    """The region's holidays in `year`, by date, named in `language` (or the country's own language)."""
    entity = _entity(region.country)
    if entity is None or not region.categories:
        return _NO_HOLIDAYS
    chosen = language if language in entity.supported_languages else entity.default_language
    return _names(region, year, chosen)


def unknown_part(region: HolidayRegion) -> Literal["country", "subdivision", "category"] | None:
    """Which part of `region` the library doesn't know, if any (spec §3.1: `calendar.unknown_region`)."""
    supported = library.list_supported_countries(include_aliases=False)
    if region.country not in supported:
        return "country"
    if region.subdivision is not None and region.subdivision not in supported[region.country]:
        return "subdivision"
    entity = _entity(region.country)
    if entity is None:
        return "country"
    if not region.categories or not set(region.categories) <= set(entity.supported_categories):
        return "category"
    return None


def match_language(country: str, locale: str | None) -> str | None:
    """The country's language that matches `locale` exactly, or else by its first part (`en` → `en_US`)."""
    entity = _entity(country)
    if not locale or entity is None:
        return None
    languages: tuple[str, ...] = tuple(entity.supported_languages)
    wanted = locale.replace("-", "_").lower()
    first = wanted.split("_")[0]
    for candidates in (
        [lang for lang in languages if lang.lower() == wanted],
        [lang for lang in languages if lang.lower() == first],
        [lang for lang in languages if lang.split("_")[0].lower() == first],
    ):
        if candidates:
            return candidates[0]
    return None


@lru_cache(maxsize=512)
def _entity(country: str) -> library.HolidayBase | None:
    try:
        return library.country_holidays(country)
    except NotImplementedError:
        return None


@lru_cache(maxsize=4096)
def _names(region: HolidayRegion, year: int, language: str | None) -> Mapping[date, str]:
    try:
        table = library.country_holidays(
            region.country,
            subdiv=region.subdivision,
            years=year,
            language=language,
            categories=region.categories,
            observed=region.observed,
        )
    except (NotImplementedError, ValueError):  # a region the library no longer knows: no holidays, not a crash
        return _NO_HOLIDAYS
    return MappingProxyType(
        {day: ", ".join(dict.fromkeys(table.get_list(day))) for day in sorted(table) if day.year == year}
    )
