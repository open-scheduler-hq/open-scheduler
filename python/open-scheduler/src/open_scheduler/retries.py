"""Retry schedules shared by the service and the plugin API. A module of its own: plugin declarations take the webhooks'
schedule as their default, and the plugin package can't import the service package while it loads."""

from datetime import timedelta
from typing import Final

__all__ = ["WEBHOOK_RETRIES"]

WEBHOOK_RETRIES: Final = tuple(
    timedelta(seconds=seconds)
    for seconds in (5, 5 * 60, 30 * 60, 2 * 3600, 5 * 3600, 10 * 3600, 14 * 3600, 20 * 3600, 24 * 3600)
)
"""The waits after the 1st to 9th failed attempt of a webhook delivery (M3 spec §7.5: the Standard Webhooks example,
about three days); then the job is `failed`. Event handlers retry on it by default (M4 spec §4.2)."""
