"""Checks a release against the packages' versions (M6 spec §4.2).

Python's and TypeScript's packages move together (`CLAUDE.md` §4.10): a release's tag, `v<version>`, must be the
version of every package that is published, and the Helm chart's `version` and `appVersion` (the image's tag), after
normalizing (npm's `1.2.0-rc.1` is Python's `1.2.0rc1`). `scripts/bump_version.py <version>` sets them all. The tag
itself must spell the version as Python or npm does (`v1.2.0rc1` or `v1.2.0-rc.1`), not another way `packaging` reads
(`v1.2.0-rc1`, `v01.2.0rc1`).

    python scripts/check-release-tag.py v0.1.0          # a tag: every package is 0.1.0
    python scripts/check-release-tag.py --same-version  # a dry run: every package has one version

On success it prints `version=<version>` and `prerelease=true|false`, for `$GITHUB_OUTPUT`; otherwise each problem on
stderr, and exits 1. It needs `packaging` (run it with `uv run`, from `python/`).
"""

import argparse
import importlib.util
import json
import re
import sys
import tomllib
from pathlib import Path

from packaging.version import InvalidVersion, Version

ROOT = Path(__file__).resolve().parent.parent
CHART = Path("deploy/helm/open-scheduler/Chart.yaml")
# Chart.yaml's two top-level lines, quoted or not (it holds nothing else this needs, so no YAML parser).
CHART_LINE = re.compile(r'^(version|appVersion):[ \t]*"?([^"\s#]+)"?[ \t]*(?:#.*)?$', re.MULTILINE)


def spellings(version: Version) -> tuple[str, str] | None:
    """`version` as Python and npm spell it (scripts/bump_version.py, beside this one), or None if npm can't."""
    spec = importlib.util.spec_from_file_location("bump_version", Path(__file__).with_name("bump_version.py"))
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    try:
        python, npm = module.spellings(str(version))
    except SystemExit:
        return None
    return str(python), str(npm)


def versions(root: Path) -> list[tuple[str, str]]:
    """Each published package's name and version as its manifest spells it: Python's (`python/*/pyproject.toml`), then
    TypeScript's (`js/*/package.json`), by folder, then the chart's two. The uv workspace's root and private npm
    packages aren't published."""
    found: list[tuple[str, str]] = []
    for path in sorted((root / "python").glob("*/pyproject.toml")):
        project = tomllib.loads(path.read_text("utf-8"))["project"]
        found.append((str(project["name"]), str(project["version"])))
    for path in sorted((root / "js").glob("*/package.json")):
        manifest = json.loads(path.read_text("utf-8"))
        if not manifest.get("private"):
            found.append((str(manifest["name"]), str(manifest["version"])))
    chart = root / CHART
    if chart.is_file():
        given = dict(CHART_LINE.findall(chart.read_text("utf-8")))
        found += [(f"the chart's {key}", given.get(key, "(missing)")) for key in ("version", "appVersion")]
    return found


def check(root: Path, tag: str | None) -> tuple[Version | None, list[str]]:
    """The version to release and the problems: against `tag`, or, without one, whether every package agrees."""
    problems: list[str] = []
    wanted: Version | None = None
    if tag is not None:
        try:
            if not tag.startswith("v"):
                raise InvalidVersion(tag)
            wanted = Version(tag[1:])
        except InvalidVersion:
            return None, [f"the tag must be v<version>, such as v0.1.0, not {tag!r}"]
        spelled = spellings(wanted)
        if spelled is None or tag[1:] not in spelled:
            would_be = f" ({' or '.join(f'v{spelling}' for spelling in spelled)})" if spelled else ""
            return None, [
                f"the tag must be v<version> as Python or npm spells it, such as v0.1.0, v0.2.0rc1 or v0.2.0-rc.1, not"
                f" {tag!r}{would_be}"
            ]
    parsed: list[tuple[str, str, Version]] = []
    for name, text in versions(root):
        try:
            parsed.append((name, text, Version(text)))
        except InvalidVersion:
            problems.append(f"{name}: {text!r} isn't a version")
    if problems or not parsed:
        return None, problems or ["no package found"]
    if wanted is None:
        if len({version for _, _, version in parsed}) > 1:
            problems.append("the packages' versions differ: they move together")
            problems.extend(f"  {name}: {text}" for name, text, _ in parsed)
        wanted = parsed[0][2]
    else:
        problems.extend(f"{name} is {text}, not {wanted}" for name, text, version in parsed if version != wanted)
    return (None if problems else wanted), problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("tag", nargs="?", help="the release's tag, v<version>")
    parser.add_argument("--same-version", action="store_true", help="check only that every package has one version")
    parser.add_argument("--root", type=Path, default=ROOT, help="the repository (default: this script's)")
    args = parser.parse_args(argv)
    if args.same_version == (args.tag is not None):
        parser.error("give a tag (v<version>) or --same-version")
    version, problems = check(args.root, args.tag)
    if version is None:
        for problem in problems:
            print(problem, file=sys.stderr)
        return 1
    print(f"version={version}")
    print(f"prerelease={'true' if version.is_prerelease else 'false'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
