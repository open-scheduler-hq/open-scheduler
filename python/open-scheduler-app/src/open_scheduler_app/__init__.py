"""Open Scheduler, the app (M7 spec §4): a host of the library like any other, which adds organizations, accounts,
sessions, first-run setup and its own API, and runs the library's API behind them."""

__version__ = "0.1.1.dev0"  # moves with the library's (CLAUDE.md §4.10); before the imports, which read it

from .app import create_app
from .hooks import AppHooks
from .settings import AppSettings, read_app_settings

__all__ = ["AppHooks", "AppSettings", "__version__", "create_app", "read_app_settings"]
