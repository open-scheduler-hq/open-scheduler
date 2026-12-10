"""The plugin's part of the API as an OpenAPI document (part A plan decision 15): its paths and the schemas they reach,
for `python/open-scheduler-ai/openapi.json`, from which the web app generates its types."""

import json
from importlib.metadata import version
from typing import Any

__all__ = ["openapi_document", "render_openapi"]

PREFIX = "/v1/plugins/ai/"


def _refs(node: Any, found: set[str]) -> None:
    if isinstance(node, dict):
        for key, value in node.items():  # pyright: ignore[reportUnknownVariableType]
            if key == "$ref" and isinstance(value, str) and value.startswith("#/components/schemas/"):
                found.add(value.removeprefix("#/components/schemas/"))
            else:
                _refs(value, found)
    elif isinstance(node, list):
        for item in node:  # pyright: ignore[reportUnknownVariableType]
            _refs(item, found)


def openapi_document() -> dict[str, Any]:
    from open_scheduler.api import create_app
    from open_scheduler.hooks import AllowAll

    from .plugin import AiPlugin

    full = create_app("sqlite://", AllowAll(), plugins=[AiPlugin(environ={})], load_entry_points=False).openapi()
    paths = {path: item for path, item in full["paths"].items() if path.startswith(PREFIX)}
    schemas: dict[str, Any] = full.get("components", {}).get("schemas", {})
    wanted: set[str] = set()
    _refs(paths, wanted)
    done: set[str] = set()
    while wanted - done:
        name = sorted(wanted - done)[0]
        done.add(name)
        _refs(schemas.get(name, {}), wanted)
    return {
        "openapi": full["openapi"],
        "info": {"title": "Open Scheduler AI plugin", "version": version("open-scheduler-ai")},
        "paths": paths,
        "components": {"schemas": {name: schemas[name] for name in sorted(done) if name in schemas}},
    }


def render_openapi() -> str:
    """`python/open-scheduler-ai/openapi.json` as committed."""
    return json.dumps(openapi_document(), indent=2, ensure_ascii=False) + "\n"
