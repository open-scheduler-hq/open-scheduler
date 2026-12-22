"""Equipment's kinds of category (M10 spec §6.2), as the template format writes them, with each text in English and
German: `resource_type` and `booking_type` answer a preset's records, `localized` picks a language. The wizard's names
that match a preset's, in any language, take it."""

import copy
from collections.abc import Sequence
from typing import Any, Final, Literal, cast

from ..leave.presets import fold

__all__ = [
    "PRESETS",
    "PRESET_NAMES",
    "Preset",
    "booking_type",
    "category_names",
    "localized",
    "match_categories",
    "resource_type",
]

Preset = Literal["instrument", "loan", "room"]
PRESETS: Final[tuple[Preset, ...]] = ("instrument", "loan", "room")
FALLBACK: Final[Preset] = "loan"
"""What a category gets whose name matches no preset: lent at the desk, without approval."""

PRESET_NAMES: Final[dict[Preset, dict[str, str]]] = {
    "instrument": {"en": "Instruments", "de": "Geräte"},
    "loan": {"en": "Loan items", "de": "Leihgeräte"},
    "room": {"en": "Meeting rooms", "de": "Besprechungsräume"},
}

_FIELDS: Final[dict[str, dict[str, Any]]] = {
    "image": {"label": {"en": "Picture", "de": "Bild"}, "type": "image"},
    "serial_number": {"label": {"en": "Serial number", "de": "Seriennummer"}, "type": "text"},
    "seats": {"label": {"en": "Seats", "de": "Plätze"}, "type": "number"},
    "location": {"label": {"en": "Location", "de": "Lage"}, "type": "text"},  # in German a site is a Standort
    "responsible": {
        "label": {"en": "Responsible", "de": "Verantwortlich"},
        "type": "principals",
        "description": {"en": "Approves its bookings.", "de": "Genehmigt seine Buchungen."},
    },
}
_THING: Final = ("image", "serial_number", "location", "responsible")
_FIELD_KEYS: Final[dict[Preset, tuple[str, ...]]] = {
    "instrument": _THING,
    "loan": _THING,
    "room": ("image", "seats", "location", "responsible"),
}

STAGE: Final[dict[str, Any]] = {
    "key": "responsible",
    "label": {"en": "Responsible", "de": "Verantwortlich"},
    "approvers": {"field": "responsible"},
}
"""The person named Responsible on the item approves (spec §6.1); an item without one, the workspace's approvers."""

QUALIFIED: Final[dict[str, Any]] = {"kind": "plugin", "name": "products.qualified"}
_EVERY: Final[list[dict[str, Any]]] = [{"kind": "working_time", "scope": "endpoints"}, QUALIFIED]

_BOOKING: Final[dict[Preset, dict[str, Any]]] = {
    "instrument": {
        "color": "#2563eb",
        "minute_step": 30,
        "approval": "required",
        "handover": "staff",
        "rules": [{"kind": "duration", "min": "PT1H", "max": "P2D"}, {"kind": "notice", "min": "P1D", "max": "P60D"}],
    },
    "loan": {
        "color": "#0d9488",
        "minute_step": 30,
        "default_amount": 1,
        "handover": "staff",
        "rules": [{"kind": "duration", "max": "P14D"}, {"kind": "notice", "max": "P180D"}],
    },
    "room": {
        "color": "#7c3aed",
        "minute_step": 15,
        "rules": [{"kind": "duration", "max": "P1D"}, {"kind": "notice", "max": "P365D"}],
    },
}


def resource_type(preset: Preset) -> dict[str, Any]:
    """The category's resource type, without its name, ids and calendar."""
    fields = [{"key": key, **copy.deepcopy(_FIELDS[key])} for key in _FIELD_KEYS[preset]]
    unit = {"en": {"one": "unit", "other": "units"}, "de": "Stück"}
    return {"capacity_unit": unit, "default_capacity": 1, "field_defs": fields}


def booking_type(preset: Preset) -> dict[str, Any]:
    """The category's booking type, without its name, ids and resource types."""
    made: dict[str, Any] = {"granularity": "minute", "kind": "equipment", **copy.deepcopy(_BOOKING[preset])}
    made["approval_stages"] = [copy.deepcopy(STAGE)]  # kept for an admin who turns approval on
    made["rules"] += copy.deepcopy(_EVERY)
    return made


def localized(value: Any, language: str) -> Any:
    """The document with each `{"en": …, "de": …}` text as its text in `language`; a capacity unit keeps both."""
    if isinstance(value, list):
        return [localized(item, language) for item in cast(list[Any], value)]
    if not isinstance(value, dict):
        return value
    found = cast(dict[str, Any], value)
    if found.keys() == {"en", "de"}:
        return found["de" if language == "de" else "en"]
    return {key: item if key == "capacity_unit" else localized(item, language) for key, item in found.items()}


def category_names(language: str | None) -> list[str]:
    """The wizard's default categories."""
    return [PRESET_NAMES[preset]["de" if language == "de" else "en"] for preset in PRESETS]


def match_categories(names: Sequence[str]) -> list[tuple[str, Preset]]:
    """Each name the wizard lists, trimmed, with its preset: the one with that name in any language that no earlier
    entry took, else `FALLBACK`. Blank and repeated names count once; "Instruments" and "Geräte" are one category."""
    made: list[tuple[str, Preset]] = []
    seen: set[str] = set()
    taken: set[Preset] = set()
    preset: Preset | None
    for name in names:
        clean = " ".join(name.split())
        if not clean or fold(clean) in seen:
            continue
        seen.add(fold(clean))
        preset = next((p for p in PRESETS if fold(clean) in {fold(n) for n in PRESET_NAMES[p].values()}), None)
        if preset in taken:
            continue
        if preset is not None:
            taken.add(preset)
        made.append((clean, preset or FALLBACK))
    return made
