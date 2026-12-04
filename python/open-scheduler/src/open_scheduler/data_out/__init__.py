"""The built-in plugins that send data out (M4 spec §11, §12): `csv`, which exports bookings, resources and balances
as CSV, and `ics`, which serves calendar feeds. Like any plugin, they import only `open_scheduler.plugins`, `.errors`,
`.schemas`, `.hooks` and `.storage`.

A host passes its own `CsvPlugin(...)` or `IcsPlugin(...)` in `plugins=` to change their settings (§2.3)."""

from .csv_plugin import CsvPlugin
from .ics_plugin import IcsPlugin

__all__ = ["CsvPlugin", "IcsPlugin"]
