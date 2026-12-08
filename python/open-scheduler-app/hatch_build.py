"""The build hook that puts the web app into the package (M7 spec §4.1; part F plan, decision 15).

An sdist or a wheel built from the repository runs the JS build first when `web_dist/index.html` is missing (pnpm in
the repository's `js/` folder), and `artifacts` ships the git-ignored build. A wheel built from that sdist finds the
build there and runs nothing. An editable install (`uv sync`) never builds: the development server serves the app.
"""

import shutil
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

from hatchling.builders.hooks.plugin.interface import BuildHookInterface

WEB_DIST = Path("src") / "open_scheduler_app" / "web_dist"
APP_WEB = "@open-scheduler/app-web"


def ensure_built(
    root: Path, version: str, *, run: Callable[..., object] = subprocess.run, pnpm: str | None = None
) -> None:
    """Build the web app into `root`'s `web_dist` unless this is an editable install or the build is there. `root` is
    the project (`python/open-scheduler-app`); the JS workspace is `js/` two folders up."""
    if version == "editable" or (root / WEB_DIST / "index.html").is_file():
        return
    js = root.parent.parent / "js"
    if not js.is_dir():
        raise RuntimeError(
            f"the web app isn't built ({WEB_DIST}/index.html is missing) and the repository's js/ folder isn't at {js}:"
            " build from a checkout of the repository, or put a build in place first (`just app-web`)"
        )
    if pnpm is None:
        raise RuntimeError("building the web app needs pnpm (https://pnpm.io) on the PATH; or run `just app-web` first")
    run([pnpm, "install", "--frozen-lockfile"], cwd=js, check=True)
    run([pnpm, "--filter", f"{APP_WEB}...", "build"], cwd=js, check=True)


class WebBuildHook(BuildHookInterface):  # type: ignore[type-arg]
    PLUGIN_NAME = "custom"

    def initialize(self, version: str, build_data: dict[str, Any]) -> None:
        ensure_built(Path(self.root), version, pnpm=shutil.which("pnpm"))
