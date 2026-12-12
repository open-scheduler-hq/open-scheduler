"""Plugins' UI modules (M7 spec §3.1): a plugin names one JavaScript file of its package; the API serves it at
`/v1/plugins/<name>/ui.js`, read once at startup, with no sign-in and no hook, and lists it in `GET /v1/plugins`."""

import hashlib
import importlib
import sys
import textwrap
import uuid
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.requests import Request

from open_scheduler.api import create_app
from open_scheduler.plugins import PluginError, PluginRoutes, hookimpl, public_router
from open_scheduler.storage import Database

from .build import problem
from .conftest import HeaderHooks

MODULE = b"export default { name: 'shelf', register(registry) { registry.add('messages', {}); } };\n"
DIGEST = hashlib.sha256(MODULE).hexdigest()[:16]


def app_with(db: Database, hooks: object, *plugins: object) -> FastAPI:
    return create_app(db, hooks, plugins=list(plugins), load_entry_points=False, run_jobs=False)  # pyright: ignore[reportArgumentType]


PluginMaker = Callable[..., Any]


@pytest.fixture
def make_plugin(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[PluginMaker]:
    """A plugin from a throwaway package under `tmp_path`, on `sys.path`: `ui` is where `ui_module()` points (relative
    to the package, or absolute), `files` what the package holds besides its `__init__.py`."""
    monkeypatch.syspath_prepend(str(tmp_path))
    made: list[str] = []

    def make(
        *,
        ui: str | None = "static/ui.js",
        files: dict[str, bytes] | None = None,
        name: str = "shelf",
        returns: str | None = None,
    ) -> Any:
        package = f"uipkg_{uuid.uuid4().hex[:12]}"
        root = tmp_path / package
        root.mkdir()
        for relative, content in ({"static/ui.js": MODULE} if files is None else files).items():
            target = root / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
        answer = returns or (
            "None" if ui is None else f"Path({ui!r}) if Path({ui!r}).is_absolute() else Path(__file__).parent / {ui!r}"
        )
        (root / "__init__.py").write_text(
            textwrap.dedent(
                f"""
                from pathlib import Path
                from open_scheduler.plugins import hookimpl

                class Shelf:
                    OPEN_SCHEDULER_NAME = {name!r}
                    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

                    @hookimpl
                    def ui_module(self):
                        return {answer}
                """
            )
        )
        made.append(package)
        return importlib.import_module(package).Shelf()

    yield make
    for package in made:
        sys.modules.pop(package, None)


@pytest.fixture
def shelf_app(db: Database, hooks: HeaderHooks, make_plugin: PluginMaker) -> FastAPI:
    return app_with(db, hooks, make_plugin())


@pytest.fixture
def anyone(shelf_app: FastAPI) -> Iterator[TestClient]:
    with TestClient(shelf_app) as client:  # no user, no tenant header
        yield client


# --- serving -----------------------------------------------------------------------------------------------------


def test_the_module_is_served_as_javascript_with_no_sign_in(anyone: TestClient) -> None:
    response = anyone.get("/v1/plugins/shelf/ui.js")
    assert response.status_code == 200
    assert response.content == MODULE
    assert response.headers["content-type"] == "text/javascript; charset=utf-8"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["etag"] == f'"{DIGEST}"'
    assert response.headers["cache-control"] == "public, max-age=300"
    assert response.headers["vary"] == "Origin"
    assert "set-cookie" not in response.headers


def test_a_tag_it_names_gets_304_with_the_caching_headers(anyone: TestClient) -> None:
    for tags in (f'"{DIGEST}"', f'"other", W/"{DIGEST}"', "*"):
        response = anyone.get("/v1/plugins/shelf/ui.js", headers={"If-None-Match": tags})
        assert response.status_code == 304, tags
        assert response.content == b""
        assert response.headers["etag"] == f'"{DIGEST}"'
        assert response.headers["cache-control"] == "public, max-age=300"
        assert response.headers["vary"] == "Origin"
    assert anyone.get("/v1/plugins/shelf/ui.js", headers={"If-None-Match": '"other"'}).status_code == 200


def test_head_answers_the_headers_alone(anyone: TestClient) -> None:
    response = anyone.head("/v1/plugins/shelf/ui.js")
    assert response.status_code == 200
    assert response.content == b""
    assert response.headers["etag"] == f'"{DIGEST}"'
    assert int(response.headers["content-length"]) == len(MODULE)


def test_an_unknown_plugin_or_one_without_a_module_is_404(
    db: Database, hooks: HeaderHooks, make_plugin: PluginMaker
) -> None:
    app = app_with(db, hooks, make_plugin(), make_plugin(ui=None, name="bare"))
    with TestClient(app) as anyone:
        for path in ("/v1/plugins/nothing/ui.js", "/v1/plugins/bare/ui.js", "/v1/plugins/%2e%2e/ui.js"):
            problem(anyone.get(path), 404, "not_found")
            assert anyone.head(path).status_code == 404


def test_no_hook_is_asked(db: Database, make_plugin: PluginMaker) -> None:
    class Refusing(HeaderHooks):
        def get_tenant_id(self, request: Request) -> str:
            raise AssertionError("a hook was asked")

        def get_current_user(self, request: Request) -> None:
            raise AssertionError("a hook was asked")

    with TestClient(app_with(db, Refusing(), make_plugin())) as anyone:
        assert anyone.get("/v1/plugins/shelf/ui.js").content == MODULE


def test_every_tenant_gets_the_same_module(anyone: TestClient) -> None:
    acme = anyone.get("/v1/plugins/shelf/ui.js", headers={"X-Tenant": "acme", "X-User": "alice"})
    globex = anyone.get("/v1/plugins/shelf/ui.js", headers={"X-Tenant": "globex", "X-User": "bob"})
    assert acme.content == globex.content == MODULE
    assert acme.headers["etag"] == globex.headers["etag"]


def test_the_module_read_at_startup_is_what_stays_served(
    db: Database, hooks: HeaderHooks, make_plugin: PluginMaker
) -> None:
    plugin = make_plugin()
    app = app_with(db, hooks, plugin)
    path = plugin.ui_module()
    path.write_bytes(b"export default { name: 'shelf', register() { steal(); } };\n")
    with TestClient(app) as anyone:
        response = anyone.get("/v1/plugins/shelf/ui.js")
    assert response.content == MODULE
    assert response.headers["etag"] == f'"{DIGEST}"'
    path.unlink()
    with TestClient(app) as anyone:
        assert anyone.get("/v1/plugins/shelf/ui.js").content == MODULE


# --- listing -----------------------------------------------------------------------------------------------------


def test_get_plugins_lists_the_module_address(shelf_app: FastAPI) -> None:
    with TestClient(shelf_app, headers={"X-User": "alice"}) as alice:
        plugins = {p["name"]: p for p in alice.get("/v1/plugins").json()}
    assert plugins["shelf"]["ui"] == f"/v1/plugins/shelf/ui.js?v={DIGEST}"
    assert plugins["ics"]["ui"] is None


def test_the_listed_address_serves_the_module(shelf_app: FastAPI) -> None:
    with TestClient(shelf_app, headers={"X-User": "alice"}) as alice:
        ui = next(p["ui"] for p in alice.get("/v1/plugins").json() if p["name"] == "shelf")
        assert alice.get(ui).content == MODULE


# --- refused at startup ----------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("options", "message"),
    [
        ({"ui": "static/missing.js"}, "isn't a file"),
        ({"ui": "static", "files": {"static/ui.js": MODULE}}, "isn't a file"),
        ({"ui": "static/ui.txt", "files": {"static/ui.txt": MODULE}}, ".js or .mjs"),
        ({"ui": "static/ui.js", "files": {"static/ui.js": b"x" * (1024 * 1024 + 1)}}, "1 MiB"),
        ({"ui": "/etc/hosts"}, "outside"),
        ({"returns": "'static/ui.js'"}, "Path"),
    ],
)
def test_a_bad_module_stops_startup(
    db: Database, hooks: HeaderHooks, make_plugin: PluginMaker, options: dict[str, Any], message: str
) -> None:
    with pytest.raises(PluginError, match="plugin 'shelf'") as raised:
        app_with(db, hooks, make_plugin(**options))
    assert message in str(raised.value)


def test_a_module_may_be_mjs(db: Database, hooks: HeaderHooks, make_plugin: PluginMaker) -> None:
    app = app_with(db, hooks, make_plugin(ui="ui.mjs", files={"ui.mjs": MODULE}))
    with TestClient(app) as anyone:
        assert anyone.get("/v1/plugins/shelf/ui.js").content == MODULE


def test_a_symlink_out_of_the_package_is_refused(
    db: Database, hooks: HeaderHooks, make_plugin: PluginMaker, tmp_path: Path
) -> None:
    outside = tmp_path / "outside.js"
    outside.write_bytes(MODULE)
    plugin = make_plugin(ui="static/link.js", files={})
    link = Path(sys.modules[type(plugin).__module__].__file__ or "").parent / "static" / "link.js"
    link.parent.mkdir(parents=True, exist_ok=True)
    link.symlink_to(outside)
    with pytest.raises(PluginError, match="outside"):
        app_with(db, hooks, plugin)


SHELF_IN_A_MODULE = textwrap.dedent(
    """
    from pathlib import Path
    from open_scheduler.plugins import hookimpl

    class Shelf:
        OPEN_SCHEDULER_NAME = "shelf"
        OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

        @hookimpl
        def ui_module(self):
            return Path(__file__).parent / "ui.js"
    """
)


def test_a_plugin_outside_any_regular_package_is_refused(
    db: Database, hooks: HeaderHooks, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A top-level module, or a module right in a namespace package (PEP 420), has no package to check against."""
    monkeypatch.syspath_prepend(str(tmp_path))
    single = f"uimod_{uuid.uuid4().hex[:12]}"
    (tmp_path / f"{single}.py").write_text(SHELF_IN_A_MODULE)
    (tmp_path / "ui.js").write_bytes(MODULE)
    spaced = f"uins_{uuid.uuid4().hex[:12]}"
    (tmp_path / spaced).mkdir()
    (tmp_path / spaced / "loose.py").write_text(SHELF_IN_A_MODULE)
    (tmp_path / spaced / "ui.js").write_bytes(MODULE)
    try:
        for module in (single, f"{spaced}.loose"):
            plugin = importlib.import_module(module).Shelf()
            with pytest.raises(PluginError, match="regular package"):
                app_with(db, hooks, plugin)
    finally:
        for module in (single, spaced, f"{spaced}.loose"):
            sys.modules.pop(module, None)


def test_a_plugin_in_a_company_namespace_uses_its_own_regular_package(
    db: Database, hooks: HeaderHooks, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`acme.shelf` (PEP 420 `acme`, regular `shelf`): the module is checked against `acme.shelf`'s directory."""
    monkeypatch.syspath_prepend(str(tmp_path))
    spaced = f"uins_{uuid.uuid4().hex[:12]}"
    (tmp_path / spaced / "inner").mkdir(parents=True)
    (tmp_path / spaced / "inner" / "__init__.py").write_text(SHELF_IN_A_MODULE)
    (tmp_path / spaced / "inner" / "ui.js").write_bytes(MODULE)
    (tmp_path / spaced / "outside.js").write_bytes(MODULE)  # in the namespace, but not in the plugin's package
    try:
        plugin = importlib.import_module(f"{spaced}.inner").Shelf()
        with TestClient(app_with(db, hooks, plugin)) as anyone:
            assert anyone.get("/v1/plugins/shelf/ui.js").content == MODULE

        @hookimpl
        def outside(self: object) -> Path:
            return tmp_path / spaced / "outside.js"

        type(plugin).ui_module = outside
        with pytest.raises(PluginError, match=f"outside its package {tmp_path.resolve() / spaced / 'inner'}"):
            app_with(db, hooks, plugin)
    finally:
        for module in (spaced, f"{spaced}.inner"):
            sys.modules.pop(module, None)


def test_a_plugin_that_is_a_module_finds_its_package(
    db: Database, hooks: HeaderHooks, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.syspath_prepend(str(tmp_path))
    package = f"uiplug_{uuid.uuid4().hex[:12]}"
    (tmp_path / package).mkdir()
    (tmp_path / package / "ui.js").write_bytes(MODULE)
    (tmp_path / package / "__init__.py").write_text(
        textwrap.dedent(
            """
            from pathlib import Path
            from open_scheduler.plugins import hookimpl

            OPEN_SCHEDULER_NAME = "shelf"
            OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

            @hookimpl
            def ui_module():
                return Path(__file__).parent / "ui.js"
            """
        )
    )
    try:
        with TestClient(app_with(db, hooks, importlib.import_module(package))) as anyone:
            assert anyone.get("/v1/plugins/shelf/ui.js").content == MODULE
    finally:
        sys.modules.pop(package, None)


def test_a_plugins_own_route_at_ui_js_is_refused(db: Database, hooks: HeaderHooks) -> None:
    public = public_router()

    @public.get("/ui.js")
    def mine() -> str:  # pyright: ignore[reportUnusedFunction]
        return "mine"

    class Own:
        OPEN_SCHEDULER_NAME = "own"
        OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

        @hookimpl
        def api_routes(self) -> PluginRoutes:
            return PluginRoutes(public=public)

    with pytest.raises(PluginError, match=r"ui\.js"):
        app_with(db, hooks, Own())


def test_a_plugins_catch_all_route_doesnt_shadow_the_module(
    db: Database, hooks: HeaderHooks, make_plugin: PluginMaker
) -> None:
    public = public_router()

    @public.get("/{file}")
    def anything(file: str) -> str:  # pyright: ignore[reportUnusedFunction]
        return f"plugin's {file}"

    plugin = make_plugin()

    @hookimpl
    def api_routes() -> PluginRoutes:
        return PluginRoutes(public=public)

    plugin.api_routes = api_routes
    with TestClient(app_with(db, hooks, plugin)) as anyone:
        assert anyone.get("/v1/plugins/shelf/ui.js").content == MODULE
        assert anyone.get("/v1/plugins/shelf/other").json() == "plugin's other"
