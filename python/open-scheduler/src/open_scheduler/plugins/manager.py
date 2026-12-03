"""Plugin discovery and registration. A plugin that doesn't support this core version stops startup (spec §4.8)."""

from collections.abc import Sequence
from importlib.metadata import entry_points
from typing import cast

import pluggy
from packaging.specifiers import InvalidSpecifier, SpecifierSet
from packaging.version import Version

from .. import __version__
from . import builtin_blocked, builtin_capacity, builtin_quotas, builtin_rules
from .spec import PROJECT, BookingCheck, Finding, HookSpec

__all__ = ["ENTRY_POINT_GROUP", "IncompatiblePluginError", "Plugins"]

ENTRY_POINT_GROUP = "open_scheduler.plugins"
REQUIRES_ATTRIBUTE = "OPEN_SCHEDULER_REQUIRES"


class IncompatiblePluginError(RuntimeError):
    """A plugin doesn't declare, or doesn't support, the running core version."""


def _check_compatible(plugin: object, name: str) -> None:
    requires = getattr(plugin, REQUIRES_ATTRIBUTE, None)
    if not isinstance(requires, str):
        raise IncompatiblePluginError(
            f"plugin {name!r} must declare {REQUIRES_ATTRIBUTE}, the core versions it supports (e.g. '>=0.1,<0.2')"
        )
    try:
        specifier = SpecifierSet(requires)
    except InvalidSpecifier as error:
        raise IncompatiblePluginError(f"plugin {name!r} has an invalid {REQUIRES_ATTRIBUTE}: {requires!r}") from error
    if not specifier.contains(Version(__version__), prereleases=True):
        raise IncompatiblePluginError(
            f"plugin {name!r} supports open-scheduler {requires}, but {__version__} is running; "
            "upgrade or remove the plugin"
        )


def _name_of(plugin: object) -> str:
    return getattr(plugin, "__name__", None) or type(plugin).__name__


class Plugins:
    """The built-in rules, installed plugins (entry-point group `open_scheduler.plugins`) and `extra` ones."""

    def __init__(self, extra: Sequence[object] = (), *, load_entry_points: bool = True) -> None:
        self._manager = pluggy.PluginManager(PROJECT)
        self._manager.add_hookspecs(HookSpec)
        # pluggy calls the last registered first, so the built-ins run as: capacity, rules, blocked periods, quotas.
        self._register(builtin_quotas, "open_scheduler.quotas")
        self._register(builtin_blocked, "open_scheduler.blocked_periods")
        self._register(builtin_rules, "open_scheduler.rules")
        self._register(builtin_capacity, "open_scheduler.capacity")
        if load_entry_points:
            for entry_point in entry_points(group=ENTRY_POINT_GROUP):
                self._register(entry_point.load(), entry_point.name)
        for plugin in extra:
            self._register(plugin, _name_of(plugin))
        self._manager.check_pending()  # an implementation of an unknown hook is a bug, not a no-op

    def _register(self, plugin: object, name: str) -> None:
        _check_compatible(plugin, name)
        self._manager.register(plugin, name=name)

    @property
    def names(self) -> list[str]:
        return [name for name, _ in self._manager.list_name_plugin()]

    def validate_booking(self, check: BookingCheck) -> list[Finding]:
        """Every plugin's findings: the built-in capacity check's, then the booking-type rules', the blocked
        periods', the quotas', and the other plugins'."""
        results = cast(list[list[Finding]], self._manager.hook.validate_booking(check=check))
        return [finding for result in results for finding in result]
