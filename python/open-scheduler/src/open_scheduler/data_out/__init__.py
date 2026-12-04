"""The built-in plugins that send data out (M4 spec §11, §12): `csv`, which exports bookings, resources and balances
as CSV, and `ics`, which serves calendar feeds. Like any plugin, they import only `open_scheduler.plugins`, `.errors`,
`.schemas`, `.hooks` and `.storage`."""
