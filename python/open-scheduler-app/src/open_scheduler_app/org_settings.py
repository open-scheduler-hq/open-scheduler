"""An organization's settings (M7 spec §6.4), kept as JSON in `osa_organization.settings`.
An odd stored value reads as its default, so a hand-edited row never breaks a request."""

import uuid
from dataclasses import dataclass
from typing import Final, Literal, cast

from .basics import known_country, known_region, known_zone
from .storage import OrganizationRow

__all__ = [
    "LANGUAGES",
    "MAX_INVITATION_DAYS",
    "MAX_TOKEN_DAYS",
    "Language",
    "OrganizationSettings",
    "Require2fa",
    "accepted_language",
    "organization_settings",
    "store_settings",
]

Require2fa = Literal["off", "admins", "everyone"]
REQUIRE_2FA: Final[tuple[Require2fa, ...]] = ("off", "admins", "everyone")
# The languages of the app's emails (part E): an organization's is used for people who chose none.
Language = Literal["en", "de"]
LANGUAGES: Final[tuple[Language, ...]] = ("en", "de")
MAX_INVITATION_DAYS: Final = 30
MAX_TOKEN_DAYS: Final = 3650


@dataclass(frozen=True)
class OrganizationSettings:
    require_2fa: Require2fa = "off"
    default_groups: tuple[uuid.UUID, ...] = ()
    invitation_days: int = 7
    token_max_days: int | None = None
    language: Language | None = None
    country: str | None = None  # the basics (M10 spec §8.1): the holidays' country and region, the time zone
    region: str | None = None
    time_zone: str | None = None

    def basics(self) -> dict[str, str]:
        """The basics it has, by the products' parameter names: a product's wizard and template take them."""
        found = {
            "country": self.country,
            "region": self.region,
            "time_zone": self.time_zone,
            "language": self.language,
        }
        return {key: value for key, value in found.items() if value is not None}


def accepted_language(header: str | None) -> Language | None:
    """The first of `LANGUAGES` a request's `Accept-Language` asks for, by its weights (`q`), else None: the language
    of the emails a request sends to whoever made it, when they chose none. The web app
    shows them that same language, picked from the browser's."""
    ranked: list[tuple[float, int, str]] = []
    for position, item in enumerate((header or "").split(",")):
        tag, _, rest = item.strip().partition(";")
        weight = 1.0
        if rest.strip().startswith("q="):
            try:
                weight = float(rest.strip()[2:])
            except ValueError:
                continue
        ranked.append((-weight, position, tag.strip().partition("-")[0].lower()))
    for weight, _, language in sorted(ranked):
        if weight < 0 and language in LANGUAGES:
            return language
    return None


def _days(value: object, most: int) -> int | None:
    """A whole number of days from 1 to `most`, else None (`True` isn't one)."""
    return value if isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= most else None


def _groups(value: object) -> tuple[uuid.UUID, ...] | None:
    if not isinstance(value, list):
        return None
    found: list[uuid.UUID] = []
    for item in cast("list[object]", value):
        if not isinstance(item, str):
            return None
        try:
            found.append(uuid.UUID(item))
        except ValueError:
            return None
    return tuple(found)


def organization_settings(row: OrganizationRow) -> OrganizationSettings:
    stored: object = row.settings
    value = cast("dict[str, object]", stored) if isinstance(stored, dict) else {}
    defaults = OrganizationSettings()
    require = value.get("require_2fa")
    groups = _groups(value.get("default_groups"))
    invitation_days = _days(value.get("invitation_days"), MAX_INVITATION_DAYS)
    token_days = _days(value.get("token_max_days"), MAX_TOKEN_DAYS)
    language = value.get("language")
    country = known_country(value.get("country"))
    return OrganizationSettings(
        require_2fa=require if require in REQUIRE_2FA else defaults.require_2fa,
        default_groups=groups if groups is not None else defaults.default_groups,
        invitation_days=invitation_days if invitation_days is not None else defaults.invitation_days,
        token_max_days=token_days,
        language=language if language in LANGUAGES else None,
        country=country,
        region=known_region(country, value.get("region")),
        time_zone=known_zone(value.get("time_zone")),
    )


def store_settings(row: OrganizationRow, settings: OrganizationSettings) -> None:
    row.settings = {
        "require_2fa": settings.require_2fa,
        "default_groups": [str(group) for group in settings.default_groups],
        "invitation_days": settings.invitation_days,
        "token_max_days": settings.token_max_days,
        "language": settings.language,
        "country": settings.country,
        "region": settings.region,
        "time_zone": settings.time_zone,
    }
