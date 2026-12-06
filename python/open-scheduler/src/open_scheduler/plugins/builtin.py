"""The built-in plugins (M4 spec §2.1): classes, made with their default settings unless a host switches one off or
passes one of its own with the same name (§2.3)."""

__all__ = ["BUILTIN_PLUGINS"]

BUILTIN_PLUGINS: tuple[type, ...]


def __getattr__(name: str) -> tuple[type, ...]:
    """`BUILTIN_PLUGINS`, imported when first read: the built-in plugins import `open_scheduler.plugins`, whose manager
    reads this list."""
    if name != "BUILTIN_PLUGINS":
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    from ..data_out.csv_plugin import CsvPlugin
    from ..data_out.ics_plugin import IcsPlugin
    from ..notices.builtin import NoticesPlugin

    return (CsvPlugin, IcsPlugin, NoticesPlugin)
