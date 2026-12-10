"""A locale's first weekday (M8 spec §8.1, part G plan decision 3): the week anchor of a template's `$relative`
starts on it. CLDR's `firstDay` data, the same as core's `js/core/src/i18n/week-start.ts` (a test compares them), and
CLDR's likely regions for bare languages (`en` is the US), generated from Node's ICU; a test in core compares them with
`Intl.Locale.maximize()`. Monday everywhere else."""

import re
from typing import Final

__all__ = ["FIRST_DAYS", "LIKELY", "first_weekday"]

_SUNDAY: Final = frozenset(
    {
        "AG",
        "AS",
        "BD",
        "BR",
        "BS",
        "BT",
        "BW",
        "BZ",
        "CA",
        "CO",
        "DM",
        "DO",
        "ET",
        "GT",
        "GU",
        "HK",
        "HN",
        "ID",
        "IL",
        "IN",
        "IS",
        "JM",
        "JP",
        "KE",
        "KH",
        "KR",
        "LA",
        "MH",
        "MM",
        "MO",
        "MT",
        "MX",
        "MZ",
        "NI",
        "NP",
        "PA",
        "PE",
        "PH",
        "PK",
        "PR",
        "PT",
        "PY",
        "SA",
        "SG",
        "SV",
        "TH",
        "TT",
        "TW",
        "UM",
        "US",
        "VE",
        "VI",
        "WS",
        "YE",
        "ZA",
        "ZW",
    }
)
_FRIDAY: Final = frozenset({"MV"})
_SATURDAY: Final = frozenset(
    {
        "AF",
        "BH",
        "DJ",
        "DZ",
        "EG",
        "IQ",
        "IR",
        "JO",
        "KW",
        "LY",
        "OM",
        "QA",
        "SD",
        "SY",
    }
)
FIRST_DAYS: Final[dict[str, int]] = {
    **dict.fromkeys(_SUNDAY, 6),
    **dict.fromkeys(_FRIDAY, 4),
    **dict.fromkeys(_SATURDAY, 5),
}
"""The regions whose week doesn't start on Monday, to their first day (0 Monday … 6 Sunday)."""

LIKELY: Final[dict[str, str]] = {
    "af": "ZA",
    "am": "ET",
    "ar": "EG",
    "az": "AZ",
    "be": "BY",
    "bg": "BG",
    "bn": "BD",
    "bs": "BA",
    "ca": "ES",
    "cs": "CZ",
    "cy": "GB",
    "da": "DK",
    "de": "DE",
    "el": "GR",
    "en": "US",
    "es": "ES",
    "et": "EE",
    "eu": "ES",
    "fa": "IR",
    "fi": "FI",
    "fil": "PH",
    "fr": "FR",
    "ga": "IE",
    "gl": "ES",
    "gu": "IN",
    "he": "IL",
    "hi": "IN",
    "hr": "HR",
    "hu": "HU",
    "hy": "AM",
    "id": "ID",
    "is": "IS",
    "it": "IT",
    "ja": "JP",
    "ka": "GE",
    "kk": "KZ",
    "km": "KH",
    "kn": "IN",
    "ko": "KR",
    "ky": "KG",
    "lo": "LA",
    "lt": "LT",
    "lv": "LV",
    "mk": "MK",
    "ml": "IN",
    "mn": "MN",
    "mr": "IN",
    "ms": "MY",
    "my": "MM",
    "nb": "NO",
    "ne": "NP",
    "nl": "NL",
    "nn": "NO",
    "no": "NO",
    "pa": "IN",
    "pl": "PL",
    "ps": "AF",
    "pt": "BR",
    "ro": "RO",
    "ru": "RU",
    "si": "LK",
    "sk": "SK",
    "sl": "SI",
    "sq": "AL",
    "sr": "RS",
    "sv": "SE",
    "sw": "TZ",
    "ta": "IN",
    "te": "IN",
    "th": "TH",
    "tr": "TR",
    "uk": "UA",
    "ur": "PK",
    "uz": "UZ",
    "vi": "VN",
    "zh": "CN",
    "zu": "ZA",
    "dv": "MV",
}
"""Bare languages to the region they maximize to (CLDR's likely subtags)."""

_REGION: Final = re.compile(r"^(?:[A-Za-z]{2}|[0-9]{3})$")


def first_weekday(locale: str) -> int:
    """The first day of `locale`'s week, 0 Monday … 6 Sunday: by its region, else the region its language maximizes
    to, else Monday. Subtags after a singleton (`-u-`, `-x-`) are extensions, never a region."""
    parts = locale.replace("_", "-").split("-")
    language = parts[0].lower()
    region: str | None = None
    for part in parts[1:]:
        if len(part) == 1:
            break
        if _REGION.match(part):
            region = part.upper()
            break
    if region is None:
        region = LIKELY.get(language)
    return FIRST_DAYS.get(region, 0) if region is not None else 0
