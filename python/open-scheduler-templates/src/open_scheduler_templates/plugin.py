"""The plugin `templates` (M8 spec §8.2): vacation and absence, equipment booking and project staffing, each a JSON
document in the template format beside this file. Nothing in the library knows a vacation, an instrument or a
project: these documents switch general features on (spec decision 1)."""

from pathlib import Path
from typing import Final

from open_scheduler.plugins import Template, hookimpl

__all__ = ["NAMES", "TemplatesPlugin", "plugin"]

HERE: Final = Path(__file__).parent
NAMES: Final = ("vacation", "equipment", "staffing")


class TemplatesPlugin:
    OPEN_SCHEDULER_NAME = "templates"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"  # the core versions it works with

    @hookimpl
    def templates(self) -> list[Template]:
        return [Template(f"templates.{name}", HERE / f"{name}.json") for name in NAMES]


plugin = TemplatesPlugin()
