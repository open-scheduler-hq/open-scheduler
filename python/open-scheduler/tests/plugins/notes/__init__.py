"""The library's test plugin `notes` (M4 spec, part A): notes on bookings, in a tenant table whose key to `os_booking`
cascades, and notes shared by link, in a system table; routes for both; the job kind `notes.remind`; and the event
handler `notes.audit`. Every test database is migrated with it."""

from pathlib import Path

from open_scheduler.plugins import EventHandler, JobKind, PluginRoutes, hookimpl

from .jobs import AUDIT, REMIND
from .models import Note, Share
from .routes import public, signed_in

__all__ = ["NOTES", "Note", "NotesPlugin", "Share"]


class NotesPlugin:
    OPEN_SCHEDULER_NAME = "notes"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    @hookimpl
    def migrations(self) -> Path:
        return Path(__file__).parent / "migrations"

    @hookimpl
    def api_routes(self) -> PluginRoutes:
        return PluginRoutes(router=signed_in, public=public)

    @hookimpl
    def job_kinds(self) -> list[JobKind]:
        return [REMIND]

    @hookimpl
    def event_handlers(self) -> list[EventHandler]:
        return [AUDIT]


NOTES = NotesPlugin()
