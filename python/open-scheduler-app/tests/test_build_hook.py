"""The build hook that puts the web app into the wheel (M7 spec §4.1; part F plan, decision 15)."""

import importlib.util
import tomllib
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

PROJECT = Path(__file__).resolve().parents[1]  # python/open-scheduler-app


def _hook_module() -> ModuleType:
    spec = importlib.util.spec_from_file_location("hatch_build", PROJECT / "hatch_build.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Recorder:
    def __init__(self) -> None:
        self.calls: list[tuple[list[str], Path]] = []

    def __call__(self, command: list[str], *, cwd: Path, check: bool) -> None:
        assert check
        self.calls.append((command, cwd))


def _project(tmp_path: Path, *, js: bool = True, built: bool = False) -> Path:
    root = tmp_path / "python" / "open-scheduler-app"
    (root / "src" / "open_scheduler_app").mkdir(parents=True)
    if js:
        (tmp_path / "js").mkdir()
    if built:
        dist = root / "src" / "open_scheduler_app" / "web_dist"
        dist.mkdir()
        (dist / "index.html").write_text("<!doctype html>")
    return root


def test_an_editable_install_builds_nothing(tmp_path: Path) -> None:
    run = Recorder()
    _hook_module().ensure_built(_project(tmp_path, js=False), "editable", run=run, pnpm="pnpm")
    assert run.calls == []


def test_a_build_that_is_there_is_kept(tmp_path: Path) -> None:
    run = Recorder()
    _hook_module().ensure_built(_project(tmp_path, built=True), "standard", run=run, pnpm="pnpm")
    assert run.calls == []


def test_a_missing_build_is_made_in_the_repositorys_js_folder(tmp_path: Path) -> None:
    run = Recorder()
    _hook_module().ensure_built(_project(tmp_path), "standard", run=run, pnpm="/bin/pnpm")
    js = tmp_path / "js"
    assert run.calls == [
        (["/bin/pnpm", "install", "--frozen-lockfile"], js),
        (["/bin/pnpm", "--filter", "@open-scheduler/app-web...", "build"], js),
    ]


def test_without_the_js_folder_the_build_says_why(tmp_path: Path) -> None:
    with pytest.raises(RuntimeError, match="js/"):
        _hook_module().ensure_built(_project(tmp_path, js=False), "standard", run=Recorder(), pnpm="pnpm")


def test_without_pnpm_the_build_says_why(tmp_path: Path) -> None:
    with pytest.raises(RuntimeError, match="pnpm"):
        _hook_module().ensure_built(_project(tmp_path), "standard", run=Recorder(), pnpm=None)


def test_the_project_declares_the_hook_for_every_target_and_ships_the_build() -> None:
    config: dict[str, Any] = tomllib.loads((PROJECT / "pyproject.toml").read_text())
    build = config["tool"]["hatch"]["build"]
    assert "custom" in build["hooks"]  # sdist and wheel alike: the wheel built from an sdist finds the build
    assert "src/open_scheduler_app/web_dist/**" in build["artifacts"]
    assert _hook_module().WebBuildHook.PLUGIN_NAME == "custom"
