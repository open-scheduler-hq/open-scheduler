"""Open Scheduler, the app (M7 spec §4): a host of the library like any other, which adds organizations, accounts,
sessions, first-run setup and its own API, and runs the library's API behind them.

Its names come through `__getattr__` (PEP 562), each with its module when it's asked for: every `open-scheduler`
command imports this package for the app's commands (`cli`), also one that only prints its help."""

import importlib
import threading
from typing import TYPE_CHECKING, Final

if TYPE_CHECKING:
    from .app import create_app
    from .hooks import AppHooks
    from .settings import AppSettings, read_app_settings

__all__ = ["AppHooks", "AppSettings", "__version__", "create_app", "read_app_settings"]

__version__ = "0.1.2.dev0"  # moves with the library's (CLAUDE.md §4.10)

_MODULES: Final = {
    "AppHooks": ".hooks",
    "AppSettings": ".settings",
    "create_app": ".app",
    "read_app_settings": ".settings",
}

# One thread loads at a time: two whose modules need each other's wait for each other, which Python 3.14 calls a
# deadlock. The one that loads may ask for another name on the way.
_loading: Final = threading.RLock()

if not TYPE_CHECKING:  # a type checker that saw it would take any name for one of the package's

    def __getattr__(name: str) -> object:
        module = _MODULES.get(name)
        if module is None:  # one of its modules, too: `from open_scheduler_app import start` then imports it
            raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
        with _loading:
            found = globals()[name] = getattr(importlib.import_module(module, __name__), name)
        return found


def __dir__() -> list[str]:
    return sorted({*globals(), *__all__})
