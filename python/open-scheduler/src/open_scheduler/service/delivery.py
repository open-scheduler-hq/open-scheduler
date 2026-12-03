"""Delivering webhook messages (M3 spec §7.4 to §7.6)."""

from datetime import timedelta
from typing import Final

from . import jobs
from .webhook_rules import DELIVERY, PING

__all__ = ["DEFAULT_TIMEOUT", "MAX_TIMEOUT", "RETRIES"]

DEFAULT_TIMEOUT: Final = timedelta(seconds=15)  # for the whole request (§7.5)
MAX_TIMEOUT: Final = timedelta(minutes=1)  # well inside a job's 5-minute lease, so a delivery never outlives its claim
RETRIES: Final = tuple(
    timedelta(seconds=seconds)
    for seconds in (5, 5 * 60, 30 * 60, 2 * 3600, 5 * 3600, 10 * 3600, 14 * 3600, 20 * 3600, 24 * 3600)
)  # after the 1st to 9th failed attempt (§7.5: the Standard Webhooks example, about three days); then `failed`


def _deliver(running: jobs.Running) -> None:
    raise NotImplementedError  # M3 part D, task 6


def _ping(running: jobs.Running) -> None:
    raise NotImplementedError  # M3 part D, task 6


jobs.KINDS[DELIVERY] = jobs.Kind(_deliver, retries=RETRIES, jitter=0.1)
jobs.KINDS[PING] = jobs.Kind(_ping)  # tried once
