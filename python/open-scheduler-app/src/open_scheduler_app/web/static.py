"""The built web app (M7 spec §4.1, §9): `/assets/…` as immutable files, the few files at
the build's top as themselves, and every other path the browser asks for as `index.html`, which the client's router
reads. The app puts this last, after the APIs, health and readiness, behind `GetOnlyRoute` and GZip."""

import mimetypes
from importlib.resources import files
from pathlib import Path, PurePosixPath
from typing import Final

from starlette.middleware.gzip import GZipMiddleware
from starlette.requests import Request
from starlette.responses import FileResponse, HTMLResponse, Response
from starlette.types import ASGIApp

from open_scheduler.server import GetOnlyRoute

__all__ = ["WEB_DIST", "WebApp", "web_app"]

WEB_DIST: Final = Path(str(files("open_scheduler_app") / "web_dist"))
INDEX: Final = "index.html"
ASSETS: Final = "assets"
_IMMUTABLE: Final = "public, max-age=31536000, immutable"  # file names carry their content's hash
_HOUR: Final = "public, max-age=3600"
# The pages for people without an account (M10 spec §6.5): their addresses hold a code, so no search engine lists them
# and no cache keeps them.
_VISITORS: Final = (["book"], ["visit"])  # a path's first part
_PRIVATE: Final = {"Cache-Control": "no-store", "X-Robots-Tag": "noindex"}
# By suffix, or by the whole name of a file without one: `mimetypes` knows some only from the system's own table.
_TYPES: Final = {
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".svg": "image/svg+xml",
    ".md": "text/markdown",
    "LICENSE": "text/plain",
}
_NOT_BUILT: Final = (
    "<!doctype html><html lang='en'><meta charset='utf-8'><title>Open Scheduler</title>"
    "<h1>The web app isn't built</h1>"
    "<p>This installation has no web app. From the repository, run <code>just app-web</code> to build it into the "
    "package, or install a released wheel, which includes it. The API answers under <code>/api/</code>.</p></html>"
)


def _media_type(path: Path) -> str:
    return _TYPES.get(path.suffix or path.name) or mimetypes.guess_type(path.name)[0] or "application/octet-stream"


class WebApp:
    """The endpoint (GET and HEAD) serving `folder`, a Vite build: `index.html`, `assets/`, and top files such as
    `favicon.svg`. A name with an empty part, `..`, a backslash or a NUL is refused, and so is anything that resolves
    outside `folder`."""

    def __init__(self, folder: Path = WEB_DIST) -> None:
        self.folder = folder

    def _file(self, parts: tuple[str, ...]) -> Path | None:
        if not parts or any(part in ("", ".", "..") or "\\" in part or "\x00" in part for part in parts):
            return None
        found = self.folder.joinpath(*parts)
        try:
            resolved = found.resolve()
        except (OSError, ValueError):
            return None
        if not resolved.is_relative_to(self.folder.resolve()) or not resolved.is_file():
            return None
        return resolved

    async def __call__(self, request: Request) -> Response:
        path: str = request.url.path
        parts = tuple(PurePosixPath(path).parts[1:]) if path != "/" else ()
        if path.endswith("/") and parts:  # `/assets/` names no file: an empty last part
            parts = (*parts, "")
        if parts[:1] == (ASSETS,):
            found = self._file(parts)
            if found is None:
                return Response("Not found", status_code=404, media_type="text/plain")
            return FileResponse(found, media_type=_media_type(found), headers={"Cache-Control": _IMMUTABLE})
        if len(parts) == 1 and parts[0] != INDEX:
            found = self._file(parts)
            if found is not None:
                return FileResponse(found, media_type=_media_type(found), headers={"Cache-Control": _HOUR})
        index = self.folder / INDEX
        if not index.is_file():
            return HTMLResponse(_NOT_BUILT, status_code=503, headers={"Cache-Control": "no-store"})
        headers = _PRIVATE if path.split("/")[1:2] in _VISITORS else {"Cache-Control": "no-cache"}
        return FileResponse(index, media_type="text/html; charset=utf-8", headers=headers)


def web_app(folder: Path = WEB_DIST) -> ASGIApp:
    """The ASGI app of the app's last route: `WebApp` behind `GetOnlyRoute` (a 405 problem for other methods) and
    GZip for answers of 1 KB and more."""
    return GZipMiddleware(GetOnlyRoute(WebApp(folder)), minimum_size=1024)
