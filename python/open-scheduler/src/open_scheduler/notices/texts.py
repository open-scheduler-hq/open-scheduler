"""The built-in notice kinds' texts (M7 spec §2.6), English and German."""

from collections.abc import Mapping
from typing import Final

MESSAGES: Final[Mapping[str, Mapping[str, str]]] = {"en": {}, "de": {}}
