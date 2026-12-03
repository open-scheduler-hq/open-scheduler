"""Delivering webhook messages (M3 spec §7.4 to §7.6)."""

from datetime import timedelta
from typing import Final

__all__ = ["DEFAULT_TIMEOUT", "MAX_TIMEOUT"]

DEFAULT_TIMEOUT: Final = timedelta(seconds=15)  # for the whole request (§7.5)
MAX_TIMEOUT: Final = timedelta(minutes=1)  # well inside a job's 5-minute lease, so a delivery never outlives its claim
