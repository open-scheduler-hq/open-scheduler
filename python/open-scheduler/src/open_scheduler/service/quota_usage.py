"""Stored quota usage (M2 spec §6.2): written with each booking, dropped when it stops counting."""

from ..storage import Database
from ..storage.models import Booking
from ..storage.tenant import OSSession

__all__ = ["drop_usage"]


def drop_usage(db: Database, s: OSSession, booking: Booking) -> None:
    """Delete the booking's usage rows, after locking the quotas they count for."""
