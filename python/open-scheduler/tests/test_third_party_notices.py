"""The third-party notices (`THIRD_PARTY_NOTICES.md`): `scripts/third_party_notices.py` writes them from the
licenses in `js/node_modules`, for what the web build and `@open-scheduler/elements` bundle; `--check` says when
they're stale."""

import importlib.util
import json
import re
import subprocess
import sys
from pathlib import Path
from types import ModuleType

import pytest

REPO = Path(__file__).resolve().parents[3]
SCRIPT = REPO / "scripts" / "third_party_notices.py"
MIT = "MIT License\n\nCopyright (c) {who}\n\nPermission is hereby granted, free of charge…\n"


def load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("third_party_notices", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True, timeout=60, check=False)


def manifest(path: Path, **fields: object) -> None:
    path.mkdir(parents=True, exist_ok=True)
    (path / "package.json").write_text(json.dumps(fields))


def package(store: Path, name: str, version: str, license_text: str | None, **fields: object) -> Path:
    """A package in a pnpm-like store: `.pnpm/<name>@<version>/node_modules/<name>`, its dependencies beside it."""
    folder = store / f"{name.replace('/', '+')}@{version}" / "node_modules" / name
    manifest(folder, name=name, version=version, license=fields.pop("license", "MIT"), **fields)
    if license_text is not None:
        (folder / "LICENSE").write_text(license_text)
    return folder


def link(owner: Path, target: Path, name: str) -> None:
    """`owner/node_modules/<name>` → `target`, as pnpm links a dependency."""
    where = owner / "node_modules" / name
    where.parent.mkdir(parents=True, exist_ok=True)
    where.symlink_to(target, target_is_directory=True)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    """A workspace: app-web needs core and a third-party `router`, which needs `cookie` and peers an optional
    `@types/x`; elements peers Bryntum's core, which ships a `licenses.md` and Font Awesome; core needs `fetcher`;
    app-web has a dev dependency that's never bundled."""
    js = tmp_path / "js"
    store = js / "node_modules" / ".pnpm"
    manifest(js / "core", name="@open-scheduler/core", version="1.0.0", dependencies={"fetcher": "^1"})
    manifest(
        js / "elements",
        name="@open-scheduler/elements",
        version="1.0.0",
        dependencies={"@open-scheduler/core": "workspace:*"},
        peerDependencies={"@bryntum/core-community": "8.0.2"},
        peerDependenciesMeta={"@bryntum/core-community": {"optional": True}},
    )
    manifest(
        js / "app-web",
        name="@open-scheduler/app-web",
        version="1.0.0",
        private=True,
        dependencies={"@open-scheduler/core": "workspace:*", "router": "^2"},
        devDependencies={"vite": "^8"},
    )
    router = package(
        store,
        "router",
        "2.0.0",
        MIT.format(who="Router authors"),
        dependencies={"cookie": "^1"},
        peerDependencies={"@types/x": "*"},
        peerDependenciesMeta={"@types/x": {"optional": True}},
        repository={"type": "git", "url": "git+https://example.org/router.git"},
    )
    cookie = package(store, "cookie", "1.2.0", MIT.format(who="Cookie authors"), homepage="https://example.org/cookie")
    link(router.parent.parent, cookie, "cookie")  # pnpm puts a package's dependencies beside it
    fetcher = package(store, "fetcher", "1.0.0", MIT.format(who="Fetcher authors"), license="BSD-3-Clause")
    types = package(store, "@types/x", "1.0.0", MIT.format(who="Types authors"))
    link(router.parent.parent, types, "@types/x")
    vite = package(store, "vite", "8.0.0", MIT.format(who="Vite authors"))
    bryntum = package(store, "@bryntum/core-community", "8.0.2", MIT.format(who="2009-2026 Bryntum AB"))
    (bryntum / "licenses.md").write_text("# Third Party Notices\n\n```\nSIL OPEN FONT LICENSE Version 1.1\n```\n")
    (bryntum / "fontawesome" / "css").mkdir(parents=True)
    (bryntum / "fontawesome" / "css" / "fontawesome.css").write_text(
        "/*!\n * Font Awesome Free 6.7.2 by @fontawesome - https://fontawesome.com\n"
        " * License - https://fontawesome.com/license/free (Icons: CC BY 4.0, Fonts: SIL OFL 1.1, Code: MIT License)\n"
        " * Copyright 2024 Fonticons, Inc.\n */\n:root { }\n"
    )
    link(js / "app-web", js / "core", "@open-scheduler/core")
    link(js / "app-web", router, "router")
    link(js / "app-web", vite, "vite")
    link(js / "elements", js / "core", "@open-scheduler/core")
    link(js / "elements", bryntum, "@bryntum/core-community")
    link(js / "core", fetcher, "fetcher")
    return tmp_path


def test_the_bundled_packages_are_the_runtime_closure_without_ours(repo: Path) -> None:
    found = [(p.name, p.version) for p in load().bundled(repo)]
    assert found == [
        ("@bryntum/core-community", "8.0.2"),  # a peer of ours: the standalone bundle holds it
        ("cookie", "1.2.0"),  # a dependency of a dependency
        ("fetcher", "1.0.0"),  # a dependency of our core
        ("router", "2.0.0"),
    ]  # not ours, not the dev dependency, not a third party's optional peer


def test_the_notices_carry_each_license_text_and_font_awesome(repo: Path) -> None:
    text = load().render(load().bundled(repo))
    for needed in (
        "Copyright (c) Router authors",
        "Copyright (c) Cookie authors",
        "Copyright (c) 2009-2026 Bryntum AB",
        "SIL OPEN FONT LICENSE Version 1.1",  # Bryntum's own notices, as it ships them
        "Font Awesome Free 6.7.2 by @fontawesome",
        "Icons: CC BY 4.0, Fonts: SIL OFL 1.1, Code: MIT License",
        "Copyright 2024 Fonticons, Inc.",
        "| fetcher | 1.0.0 | BSD-3-Clause |",
        "https://example.org/cookie",
        "https://example.org/router",
    ):
        assert needed in text, needed
    assert "Vite authors" not in text and "Types authors" not in text
    # A license text holding a fence is fenced with a longer one, so the Markdown stays whole.
    assert "````text\n# Third Party Notices\n\n```\nSIL" in text


def test_a_bundled_package_without_a_license_file_stops_the_script(repo: Path) -> None:
    (next((repo / "js/node_modules/.pnpm").glob("cookie@*")) / "node_modules/cookie/LICENSE").unlink()
    with pytest.raises(SystemExit, match=r"cookie 1\.2\.0 ships no license file"):
        load().bundled(repo)


@pytest.mark.parametrize("license_id", ["GPL-3.0-only", "SEE LICENSE IN LICENSE", "(MIT OR GPL-2.0)", None])
def test_a_license_that_isnt_on_the_list_stops_the_script(repo: Path, license_id: str | None) -> None:
    """Its text would be copied like any other's: whether we may ship it is a person's decision."""
    path = next((repo / "js/node_modules/.pnpm").glob("cookie@*")) / "node_modules/cookie/package.json"
    fields = json.loads(path.read_text()) | {"license": license_id}
    path.write_text(json.dumps({key: value for key, value in fields.items() if value is not None}))
    for args in ([], ["--check"]):
        done = run("--root", str(repo), *args)
        assert done.returncode == 1
        assert f"cookie 1.2.0: {license_id or '(none)'}" in done.stderr and "ALLOWED_LICENSES" in done.stderr
    assert not (repo / "THIRD_PARTY_NOTICES.md").exists()


def test_the_open_font_license_is_allowed_for_font_packages_alone(repo: Path) -> None:
    """Fontsource's packages hold a font, which it is made for; on code it would be a person's decision, as any other
    license that isn't on the list."""
    store = repo / "js" / "node_modules" / ".pnpm"
    inter = package(
        store,
        "@fontsource-variable/inter",
        "5.0.0",
        "Copyright (c) Inter authors\n\nSIL OPEN FONT LICENSE\n",
        license="OFL-1.1",
    )
    link(repo / "js" / "app-web", inter, "@fontsource-variable/inter")
    path = repo / "js" / "app-web" / "package.json"
    fields = json.loads(path.read_text())
    fields["dependencies"]["@fontsource-variable/inter"] = "^5"
    path.write_text(json.dumps(fields))
    text = load().render(load().bundled(repo))
    assert "| @fontsource-variable/inter | 5.0.0 | OFL-1.1 |" in text and "Copyright (c) Inter authors" in text

    cookie = next(store.glob("cookie@*")) / "node_modules/cookie/package.json"
    cookie.write_text(json.dumps(json.loads(cookie.read_text()) | {"license": "OFL-1.1"}))
    with pytest.raises(SystemExit, match=r"cookie 1\.2\.0: OFL-1\.1") as stopped:
        load().bundled(repo)
    assert "inter" not in str(stopped.value)


def test_the_task_runner_uses_the_projects_python() -> None:
    """Not whichever `python3` is first on the PATH: macOS's own is 3.9, too old for the script."""
    recipes = [line for line in (REPO / "justfile").read_text().splitlines() if SCRIPT.name in line]
    assert len(recipes) == 2 and all("uv run python ../scripts/" in line for line in recipes), recipes


def test_check_says_when_the_file_is_stale(repo: Path) -> None:
    assert run("--root", str(repo)).returncode == 0
    assert (repo / "THIRD_PARTY_NOTICES.md").is_file()
    assert run("--root", str(repo), "--check").returncode == 0
    (next((repo / "js/node_modules/.pnpm").glob("cookie@*")) / "node_modules/cookie/LICENSE").write_text("changed\n")
    done = run("--root", str(repo), "--check")
    assert done.returncode == 1
    assert "THIRD_PARTY_NOTICES.md is out of date" in done.stderr and "just third-party-notices" in done.stderr


@pytest.mark.skipif(not (REPO / "js" / "node_modules").is_dir(), reason="needs the JS dependencies (pnpm install)")
def test_the_committed_notices_are_current() -> None:
    done = run("--check")
    assert done.returncode == 0, done.stderr
    text = (REPO / "THIRD_PARTY_NOTICES.md").read_text()
    for name in (
        "@bryntum/scheduler-community",
        "@bryntum/calendar-community",
        "react-dom",
        "intl-messageformat",
        "@mui/material",
        "@fontsource-variable/inter",
    ):
        assert f"| {name} |" in text, name
    assert "Font Awesome Free" in text and "SIL OPEN FONT LICENSE" in text


def test_a_package_the_bundler_drops_is_left_out_with_what_it_alone_needs(repo: Path) -> None:
    """The closure is a superset: a dependency the bundler drops (server-side code, types only) isn't shipped, so its
    license isn't a notice we owe, nor are its own dependencies'."""
    found = [p.name for p in load().bundled(repo, left_out={"cookie": "server-side cookies, dropped by the bundler"})]
    assert found == ["@bryntum/core-community", "fetcher", "router"]


@pytest.mark.skipif(not (REPO / "js" / "node_modules").is_dir(), reason="needs the JS dependencies (pnpm install)")
def test_the_committed_notices_hold_only_what_the_bundles_ship_and_no_email_address() -> None:
    """Built with source maps, the web build and the standalone bundle hold none of these;
    cookie-es's license names its authors' email addresses, which the notices would serve from every installation.
    clsx is in the bundle, and its copyright line, which its license asks us to keep, holds its author's: it stays."""
    text = (REPO / "THIRD_PARTY_NOTICES.md").read_text()
    for dropped in (
        "cookie-es",
        "@remix-run/route-pattern",
        "openapi-typescript-helpers",
        "@emotion/babel-plugin",
        "@babel/parser",  # what only that one needs
        "@mui/types",
        "@types/react",
        "csstype",
        "loose-envify",
        "object-assign",
    ):
        assert f"| {dropped} |" not in text, dropped
    for section in text.replace("@bryntum/", "").replace("@formatjs/", "").split("\n## "):
        if not section.startswith("clsx "):
            assert re.search(r"[\w.+-]+@[\w-]+\.[\w.]+", section) is None, section.partition("\n")[0]
