"""Writes `THIRD_PARTY_NOTICES.md`: the licenses of the third-party JavaScript our builds bundle.

Two builds bundle third-party code: the app's web build (`js/app-web`, shipped in the app's wheel and image) and
`@open-scheduler/elements` (Bryntum's CSS and Font Awesome's icon font in every build, all of Bryntum in
`dist/standalone/os-elements.js`). The packages are their runtime closure, read from the installed `js/node_modules`
(so from the lockfile): `dependencies`, `optionalDependencies` and `peerDependencies` (a third party's optional peers
aside), through our own workspace packages, which aren't listed, less those the bundler drops (`LEFT_OUT`). Each
package's license files are copied as it ships them, and Bryntum's `licenses.md` (its own third-party notices, with
the SIL Open Font License) with them. A license that isn't in `ALLOWED_LICENSES` stops the script: a person decides.
The one exception is that font license on a font package (`FONT_PACKAGES`), as the web app's Inter is.

    python scripts/third_party_notices.py          # rewrite THIRD_PARTY_NOTICES.md (`just third-party-notices`)
    python scripts/third_party_notices.py --check  # exit 1 when it's out of date (`just lint`)

It needs `pnpm install` in `js/` first, and nothing but the standard library.
"""

import argparse
import json
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = "THIRD_PARTY_NOTICES.md"
SCRIPT = Path(__file__).name
# The workspace packages whose builds bundle third-party code.
BUNDLES = ("app-web", "elements")  # in js/
LICENSE_FILE = re.compile(r"^(licen[cs]e|copying|notice)([.-].*)?$", re.IGNORECASE)
# The licenses (SPDX ids, as `package.json` names them) we may bundle in our MIT packages, with their texts. For
# another, or an expression: check what it asks for before adding it here, or do without the package.
ALLOWED_LICENSES = frozenset({"MIT", "ISC", "0BSD", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0"})
# A font's license, for the packages that hold nothing but a font: their names begin so. On code it stops the script.
FONT_LICENSE = "OFL-1.1"
FONT_PACKAGES = ("@fontsource/", "@fontsource-variable/")
# Bryntum ships its own third-party notices beside its license (Font Awesome, chronograph, the OFL's text).
EXTRA_FILES = {"@bryntum/": ("licenses.md",)}
FONT_AWESOME_FROM = "@bryntum/core-community"
# Dependencies the bundler drops, so no bundle ships them (checked against both bundles' source maps): their license
# isn't a notice we owe, nor are the packages only they need. One in use would show in a source map's `sources`.
LEFT_OUT = {
    "cookie-es": "react-router's server-side cookies",
    "@remix-run/route-pattern": "an entry point of react-router's the app doesn't import",
    "openapi-typescript-helpers": "openapi-fetch's types only",
    "@emotion/babel-plugin": "a build step of Emotion's we don't use, with all of Babel behind it",
    "@mui/types": "MUI's types only",
    "@types/prop-types": "types only",
    "@types/react": "types only",
    "@types/react-transition-group": "types only",
    "csstype": "types only",
    "loose-envify": "a build step of prop-types and react-transition-group for older bundlers",
    "object-assign": "prop-types' checks while developing",
}
FONT_AWESOME_CSS = Path("fontawesome/css/fontawesome.css")


@dataclass(frozen=True)
class Package:
    name: str
    version: str
    license: str
    url: str
    texts: tuple[tuple[str, str], ...]  # (file name, text)
    folder: Path


def read_manifest(folder: Path) -> dict[str, Any]:
    return json.loads((folder / "package.json").read_text("utf-8"))


def resolve(start: Path, name: str) -> Path | None:
    """Where Node finds `name` from the package in `start`: each `node_modules` up from it (pnpm's links included)."""
    folder = start
    while True:
        if folder.name != "node_modules":
            candidate = folder / "node_modules" / name
            if (candidate / "package.json").is_file():
                return candidate.resolve()
        if folder.parent == folder:
            return None
        folder = folder.parent


def is_ours(folder: Path, js: Path) -> bool:
    return folder.is_relative_to(js) and "node_modules" not in folder.relative_to(js).parts


def url_of(manifest: dict[str, Any]) -> str:
    repository: object = manifest.get("repository")
    if isinstance(repository, dict):
        repository = cast(dict[str, object], repository).get("url")
    url = str(manifest.get("homepage") or repository or "")
    return re.sub(r"\.git$", "", re.sub(r"^git\+", "", url))


def license_texts(folder: Path, name: str) -> tuple[tuple[str, str], ...]:
    files = sorted(path.name for path in folder.iterdir() if path.is_file() and LICENSE_FILE.match(path.name))
    for prefix, extra in EXTRA_FILES.items():
        if name.startswith(prefix):
            files += [file for file in extra if (folder / file).is_file()]
    return tuple((file, normalized((folder / file).read_text("utf-8"))) for file in files)


def normalized(text: str) -> str:
    return "\n".join(line.rstrip() for line in text.replace("\r\n", "\n").strip("\n").split("\n"))


def is_allowed(package: Package) -> bool:
    return package.license in ALLOWED_LICENSES or (
        package.license == FONT_LICENSE and package.name.startswith(FONT_PACKAGES)
    )


def bundled(root: Path, left_out: dict[str, str] = LEFT_OUT) -> list[Package]:
    """The third-party packages the bundles hold, by name, without those `left_out` and what only they need. Stops
    (`SystemExit`) on one without a license file, or whose license isn't in `ALLOWED_LICENSES` (a font's aside)."""
    js = (root / "js").resolve()
    todo = [js / bundle for bundle in BUNDLES]
    seen: set[Path] = set()
    found: dict[tuple[str, str], Package] = {}
    while todo:
        folder = todo.pop()
        if folder in seen:
            continue
        seen.add(folder)
        manifest = read_manifest(folder)
        ours = is_ours(folder, js)
        if not ours and manifest.get("name") in left_out:
            continue
        optional = {name for name, meta in manifest.get("peerDependenciesMeta", {}).items() if meta.get("optional")}
        needs = [
            *manifest.get("dependencies", {}),
            *manifest.get("optionalDependencies", {}),
            *(name for name in manifest.get("peerDependencies", {}) if ours or name not in optional),
        ]
        for need in needs:
            where = resolve(folder, need)
            if where is not None:
                todo.append(where)
            elif need not in manifest.get("optionalDependencies", {}) and need not in optional:
                raise SystemExit(f"{manifest['name']} needs {need}, which isn't installed: run `pnpm install` in js/")
        if ours:
            continue
        name, version = str(manifest["name"]), str(manifest["version"])
        texts = license_texts(folder, name)
        if not texts:
            raise SystemExit(f"{name} {version} ships no license file: add its notice to {OUTPUT} by hand")
        found[(name, version)] = Package(
            name, version, str(manifest.get("license", "")), url_of(manifest), texts, folder
        )
    packages = [found[key] for key in sorted(found)]
    if refused := [package for package in packages if not is_allowed(package)]:
        names = "\n".join(f"{package.name} {package.version}: {package.license or '(none)'}" for package in refused)
        raise SystemExit(f"Bundled packages whose license isn't in ALLOWED_LICENSES (scripts/{SCRIPT}):\n{names}")
    return packages


def fenced(text: str) -> str:
    """`text` in a code block whose fence is longer than any run of backticks in it."""
    longest = max((len(run) for run in re.findall(r"`+", text)), default=0)
    fence = "`" * max(3, longest + 1)
    return f"{fence}text\n{text}\n{fence}"


def font_awesome(packages: list[Package]) -> str:
    """Font Awesome's own notice, from the header of the CSS Bryntum ships with the font, when Bryntum is bundled."""
    source = next((package for package in packages if package.name == FONT_AWESOME_FROM), None)
    if source is None:
        return ""
    css = (source.folder / FONT_AWESOME_CSS).read_text("utf-8")
    header = re.match(r"/\*!(.*?)\*/", css, re.DOTALL)
    if header is None:
        raise SystemExit(f"{FONT_AWESOME_FROM}/{FONT_AWESOME_CSS} has no license header")
    notice = "\n".join(line.strip().lstrip("*").strip() for line in header.group(1).strip().splitlines())
    return (
        "## Font Awesome Free\n\n"
        f"Bryntum's icons are Font Awesome Free's solid icon font, which comes with `{FONT_AWESOME_FROM}`;"
        " `@open-scheduler/elements` and the web build bundle that font file. Its notice, as Font Awesome ships it:\n\n"
        f"{fenced(notice)}\n\n"
        "The icons are licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), the font under the"
        " SIL Open Font License 1.1 (its text is in Bryntum's notices below), the code under the MIT License.\n\n"
    )


def render(packages: list[Package]) -> str:
    groups: dict[tuple[tuple[str, str], ...], list[Package]] = {}
    for package in packages:
        groups.setdefault(package.texts, []).append(package)
    lines = [
        "# Third-party notices",
        "",
        "<!-- Written by scripts/third_party_notices.py from js/node_modules: don't edit it by hand;"
        " `just third-party-notices` rewrites it. -->",
        "",
        "Open Scheduler is licensed under the MIT License (`LICENSE`). Two of its builds bundle third-party"
        " JavaScript: the app's web build (`open_scheduler_app/web_dist`, in the `open-scheduler-app` package and the"
        " app's image) and `@open-scheduler/elements` (Bryntum's styles and icon font in every build, all of Bryntum"
        " in `dist/standalone/os-elements.js`). Their packages and license texts follow.",
        "",
        "The Python packages bundle no third-party code: each dependency is installed as its own distribution, with its"
        " license in its metadata.",
        "",
        "| Package | Version | License |",
        "|---|---|---|",
        *(f"| {package.name} | {package.version} | {package.license} |" for package in packages),
        "",
        "",
    ]
    text = "\n".join(lines) + font_awesome(packages)
    for texts, members in groups.items():
        heading = ", ".join(f"{package.name} {package.version}" for package in members)
        details = "\n".join(f"- {package.name}: {package.license}, {package.url}".rstrip(", ") for package in members)
        body = "\n\n".join(f"{file}:\n\n{fenced(content)}" for file, content in texts)
        text += f"## {heading}\n\n{details}\n\n{body}\n\n"
    return text.rstrip("\n") + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("--check", action="store_true", help=f"exit 1 when {OUTPUT} is out of date")
    parser.add_argument("--root", type=Path, default=ROOT, help="the repository (default: this script's)")
    args = parser.parse_args(argv)
    packages = bundled(args.root)
    text = render(packages)
    target: Path = args.root / OUTPUT
    if args.check:
        if not target.is_file() or target.read_text("utf-8") != text:
            print(f"{OUTPUT} is out of date: run `just third-party-notices` and commit it", file=sys.stderr)
            return 1
        print(f"{OUTPUT} is current")
        return 0
    target.write_text(text, "utf-8")
    print(f"wrote {OUTPUT}: {len(packages)} packages")
    return 0


if __name__ == "__main__":
    sys.exit(main())
