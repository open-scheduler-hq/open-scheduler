"""The floors `pyproject.toml` declares hold the APIs the library uses: a host may install the oldest version a floor
allows (review of M4 part A, I1: plugin routes needed a newer FastAPI than the floor, so `open_scheduler.api` didn't
import on the versions in between)."""

import tomllib
from pathlib import Path

from packaging.requirements import Requirement
from packaging.version import Version

PYPROJECT = Path(__file__).resolve().parents[1] / "pyproject.toml"


def floor(name: str) -> Version:
    """The lowest version of `name` that the library's dependencies allow."""
    declared = tomllib.loads(PYPROJECT.read_text(encoding="utf-8"))["project"]["dependencies"]
    [requirement] = [Requirement(text) for text in declared if Requirement(text).name == name]
    [lowest] = [Version(spec.version) for spec in requirement.specifier if spec.operator == ">="]
    return lowest


def test_fastapi_floor_has_what_plugin_routes_use() -> None:
    """`fastapi.routing.iter_route_contexts`, which walks routers included into a plugin's, came with FastAPI 0.138."""
    assert floor("fastapi") >= Version("0.138")
