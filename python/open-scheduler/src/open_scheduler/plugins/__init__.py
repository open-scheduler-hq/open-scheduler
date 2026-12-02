"""Plugins: pluggy hooks, entry-point discovery and the built-in rules (spec §4.8)."""

from .manager import ENTRY_POINT_GROUP, IncompatiblePluginError, Plugins
from .spec import BookingCheck, Finding, hookimpl

__all__ = ["ENTRY_POINT_GROUP", "BookingCheck", "Finding", "IncompatiblePluginError", "Plugins", "hookimpl"]
