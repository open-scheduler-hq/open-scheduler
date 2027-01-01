"""The package (M8 spec §8.2): its version moves with the library's, and its entry point names the plugin."""

import re
import shutil
import subprocess
from importlib.metadata import entry_points, version
from pathlib import Path

import pytest

import open_scheduler
from open_scheduler_products import ProductsPlugin, plugin


def test_the_version_is_the_librarys() -> None:
    assert version("open-scheduler-products") == open_scheduler.__version__


def test_the_entry_point_loads_the_plugin() -> None:
    (found,) = [e for e in entry_points(group="open_scheduler.plugins") if e.name == "products"]
    assert found.load() is plugin
    assert isinstance(plugin, ProductsPlugin) and plugin.OPEN_SCHEDULER_NAME == "products"


def test_the_plugin_offers_the_packs_and_the_products_templates() -> None:
    names = [
        "products.leave",
        "products.equipment",
        "products.planning",
        "products.leave_product",
        "products.leave_samples",
        "products.equipment_product",
        "products.equipment_samples",
        "products.planning_product",
        "products.planning_samples",
        "products.gantt_product",
        "products.gantt_samples",
    ]
    assert [t.name for t in plugin.templates()] == names


REPO = Path(__file__).resolve().parents[3]
OLD = "templates"  # the pack's name before M10 (spec §13); joined below, so this file doesn't name what it looks for


@pytest.mark.skipif(shutil.which("git") is None or not (REPO / ".git").exists(), reason="needs the git checkout")
def test_no_file_names_the_old_template_pack() -> None:
    """The pack is `open-scheduler-products` (M10 spec §13): no file but dated specs and the changelog names the old
    package, its import name or its `templates.` ids. The template format's page keeps its file name."""
    old = re.compile(
        "|".join(["open-scheduler-" + OLD, "open_scheduler_" + OLD, "[\"']" + OLD + "\\.[a-z_]", OLD + "\\.[{$]"])
    )
    page = re.compile("[\"']" + OLD + "\\.md\\b")
    listed = subprocess.run(
        ["git", "grep", "-nE", old.pattern, "--", ".", ":!docs/specs/", ":!CHANGELOG.md", ":!private/"],
        cwd=REPO,
        capture_output=True,
        text=True,
        check=False,
    ).stdout.splitlines()
    found = [line for line in listed if old.search(page.sub("", line.split(":", 2)[2]))]
    assert found == [], found[:20]
