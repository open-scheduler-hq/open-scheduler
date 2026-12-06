"""Plugins' UI modules (M7 spec §3.1): `GET /v1/plugins/<name>/ui.js` serves the file a plugin's `ui_module()` named,
as read at startup. It asks no hook and has no user or tenant: it serves installed code, the same for everyone, and
holds no data. It is registered before the plugins' own routes, so a plugin's route can't stand in for it."""

from typing import Any

from fastapi import Request, Response

from ...errors import NotFound
from ..plugin_routes import Public, public_router
from ..routing import problems

__all__ = ["CACHE_CONTROL", "MEDIA_TYPE", "plugin_ui"]

MEDIA_TYPE = "text/javascript; charset=utf-8"
CACHE_CONTROL = "public, max-age=300"
_MODULE: dict[int | str, dict[str, Any]] = {
    200: {
        "description": "The module: JavaScript whose default export is `{name, register(registry, context)}`. "
        "`HEAD` answers its headers alone.",
        "content": {"text/javascript": {"schema": {"type": "string"}}},
    },
    304: {"description": "Not modified: `If-None-Match` names the module's `ETag`."},
}
_RESPONSES = {**{status: r for status, r in problems().items() if status != 401}, **_MODULE}

plugin_ui = public_router()


@plugin_ui.get(
    "/plugins/{name}/ui.js", name="plugin_ui_module", tags=["plugins"], response_class=Response, responses=_RESPONSES
)
@plugin_ui.head(
    "/plugins/{name}/ui.js",
    name="plugin_ui_module_head",
    tags=["plugins"],
    response_class=Response,
    responses=_RESPONSES,
)
def plugin_ui_module(name: str, request: Request, scheduler: Public) -> Response:
    """A plugin's UI module, as `GET /v1/plugins` lists it in `ui`; no sign-in. A tag of the module in `If-None-Match`
    gets 304. `Vary: Origin`, since a cross-origin `import()` reads it with CORS."""
    module = scheduler.plugins.ui_modules.get(name)
    if module is None:
        raise NotFound(f"plugin {name!r} has no UI module")
    etag = f'"{module.digest}"'
    headers = {
        "ETag": etag,
        "Cache-Control": CACHE_CONTROL,
        "Vary": "Origin",
        "X-Content-Type-Options": "nosniff",
    }
    if _matches(request.headers.getlist("if-none-match"), etag):
        return Response(status_code=304, headers=headers)
    return Response(module.content, media_type=MEDIA_TYPE, headers=headers)  # to `HEAD` too: the server sends no body


def _matches(values: list[str], etag: str) -> bool:
    """Whether `If-None-Match` names the tag, compared weakly (RFC 9110 §13.1.2), or is `*`."""
    tags = (part.strip() for value in values for part in value.split(","))
    return any(tag == "*" or tag.removeprefix("W/") == etag for tag in tags)
