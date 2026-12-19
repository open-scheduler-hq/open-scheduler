"""An organization's basics (M10 spec §8.1): its country and region, for public holidays, and its time zone. The
setup asks for them, the organization's admins change them, and a product's wizard and template take them as their
defaults. Stored with the organization's settings (`org_settings`)."""

from open_scheduler.engine import holidays
from open_scheduler.engine.localtime import UnknownZone, zone

from .errors import field_error

__all__ = ["check_country", "check_region", "check_zone", "known_country", "known_region", "known_zone"]


def known_country(value: object) -> str | None:
    """`value` when it's a country the holiday library knows (`DE`, exactly as listed), else None."""
    return value if isinstance(value, str) and value in holidays.countries() else None


def known_region(country: str | None, value: object) -> str | None:
    """`value` when it's one of `country`'s regions (`BY` of `DE`), else None."""
    if country is None or not isinstance(value, str):
        return None
    found = holidays.country(country)
    return value if found is not None and value in {code for code, _ in found.regions} else None


def known_zone(value: object) -> str | None:
    """`value` when it's an IANA time zone this server knows (`Europe/Berlin`, exactly), else None."""
    if not isinstance(value, str):
        return None
    try:
        zone(value)
    except UnknownZone:
        return None
    return value


def check_country(value: str | None) -> str | None:
    """The country, or None; 422 `country.unknown` at `country` for one the holiday library doesn't know."""
    if value is not None and known_country(value) is None:
        raise field_error("country.unknown", "country")
    return value


def check_region(country: str | None, value: str | None) -> str | None:
    """The region, or None; 422 `region.unknown` at `region` for one that isn't `country`'s (or without a country)."""
    if value is not None and known_region(country, value) is None:
        raise field_error("region.unknown", "region")
    return value


def check_zone(value: str | None) -> str | None:
    """The time zone, or None; 422 `zone.unknown` at `time_zone` for one this server doesn't know."""
    if value is not None and known_zone(value) is None:
        raise field_error("zone.unknown", "time_zone")
    return value
