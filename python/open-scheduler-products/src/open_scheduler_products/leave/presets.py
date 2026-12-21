"""Leave's defaults per country (M10 spec §2.3: DE, AT, CH, GB, US, else a generic preset): the vacation days a year
and carry-over; and the preset leave types' names (spec §5.2), as `leave.json` names them."""

from dataclasses import dataclass
from typing import Final

__all__ = ["GENERIC", "PRESETS", "LeavePreset", "leave_type_names", "preset_for", "preset_names"]


@dataclass(frozen=True)
class LeavePreset:
    """Vacation days a year, and carry-over: at most `carry_over_max` days (None: no cap), expiring after
    `carry_over_expires_after`, an ISO 8601 period (None: they don't expire)."""

    days: int
    carry_over_max: int | None
    carry_over_expires_after: str | None


PRESETS: Final[dict[str, LeavePreset]] = {
    "DE": LeavePreset(30, 5, "P3M"),  # § 7 BUrlG: carried-over days by the end of March
    "AT": LeavePreset(25, None, None),
    "CH": LeavePreset(20, None, None),
    "GB": LeavePreset(25, 5, None),
    "US": LeavePreset(15, 5, None),
}
GENERIC: Final = LeavePreset(20, 5, None)

_NAMES: Final[dict[str, tuple[str, str, str, str]]] = {
    "en": ("Vacation", "Sick leave", "Unpaid leave", "Training"),
    "de": ("Urlaub", "Krankheit", "Unbezahlter Urlaub", "Weiterbildung"),
}
PRESET_REFS: Final = ("vacation", "sick", "unpaid", "training")
"""The template's leave types, in the order of the names."""


def preset_for(country: str | None) -> LeavePreset:
    return PRESETS.get((country or "").upper(), GENERIC)


def leave_type_names(language: str | None) -> tuple[str, str, str, str]:
    return _NAMES["de"] if language == "de" else _NAMES["en"]


def preset_names(index: int) -> set[str]:
    """The names, in every language, of the preset at `index`, folded for comparing."""
    return {fold(names[index]) for names in _NAMES.values()}


def fold(name: str) -> str:
    return " ".join(name.split()).casefold()
