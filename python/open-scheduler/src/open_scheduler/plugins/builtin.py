"""The built-in plugins (M4 spec §2.1): classes, made with their default settings unless a host switches one off or
passes one of its own with the same name (§2.3). Part D adds `csv` and `ics`."""

__all__ = ["BUILTIN_PLUGINS"]

BUILTIN_PLUGINS: tuple[type, ...] = ()
