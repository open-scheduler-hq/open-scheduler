"""The package (M8 spec §8.2): its version moves with the library's, and its entry point names the plugin."""

from importlib.metadata import entry_points, version

import open_scheduler
from open_scheduler_templates import TemplatesPlugin, plugin


def test_the_version_is_the_librarys() -> None:
    assert version("open-scheduler-templates") == open_scheduler.__version__


def test_the_entry_point_loads_the_plugin() -> None:
    (found,) = [e for e in entry_points(group="open_scheduler.plugins") if e.name == "templates"]
    assert found.load() is plugin
    assert isinstance(plugin, TemplatesPlugin) and plugin.OPEN_SCHEDULER_NAME == "templates"


def test_the_plugin_offers_the_three_templates() -> None:
    assert [t.name for t in plugin.templates()] == ["templates.vacation", "templates.equipment", "templates.staffing"]
