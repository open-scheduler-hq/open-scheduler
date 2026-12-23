"""Compares a release's files with what PyPI or npm already holds, just before the release uploads them
(.github/workflows/release.yml, its `pypi` and `npm` jobs).

    python3 scripts/check_published.py pypi dist/python/
    python3 scripts/check_published.py npm dist/npm/

A version on PyPI or npm is final. A file the registry doesn't have yet is printed on stdout: it's to upload. One it
has, the same (a re-run after an upload that stopped halfway), is skipped, said on stderr. One it has under that name
with another digest (a tag moved to another commit, another build) stops it: exit 1, and nothing is uploaded; so does a
registry that doesn't answer, since not knowing isn't "new". PyPI's digests come from its JSON API
(`/pypi/<project>/<version>/json`, each file's sha256), npm's from the registry (`dist.integrity`, the tarball's
sha512). Standard library only: the jobs run it with the runner's python3.
"""

import argparse
import base64
import hashlib
import json
import re
import sys
import tarfile
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

PYPI = "https://pypi.org/pypi"
NPM = "https://registry.npmjs.org"
Fetch = Callable[[str], dict[str, Any] | None]


def fetch_json(url: str) -> dict[str, Any] | None:
    """The registry's JSON at `url`, or None when it answers 404 (nothing published there). Anything else raises."""
    request = urllib.request.Request(url, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=30) as answer:
            return cast(dict[str, Any], json.load(answer))
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        raise


def pypi_files(folder: Path, fetch: Fetch) -> tuple[list[Path], list[str], list[str]]:
    """The files to upload, the ones skipped, and the problems: each sdist and wheel against the files PyPI lists for
    its project's version."""
    new: list[Path] = []
    skipped: list[str] = []
    problems: list[str] = []
    published: dict[str, dict[str, str]] = {}
    for path in sorted(folder.iterdir()):
        stem = path.name.removesuffix(".whl").removesuffix(".tar.gz")
        project, version = stem.split("-")[:2]
        url = f"{PYPI}/{re.sub(r'[-_.]+', '-', project).lower()}/{version}/json"
        if url not in published:
            answer = fetch(url) or {}
            files = cast(list[dict[str, Any]], answer.get("urls", []))
            published[url] = {str(file["filename"]): str(file["digests"]["sha256"]) for file in files}
        theirs = published[url].get(path.name)
        ours = hashlib.sha256(path.read_bytes()).hexdigest()
        if theirs is None:
            new.append(path)
        elif theirs == ours:
            skipped.append(f"{path.name}: on PyPI already, the same file: skipped")
        else:
            problems.append(f"{path.name}: PyPI has another file under this name (sha256 {theirs}, this one's {ours})")
    return new, skipped, problems


def npm_files(folder: Path, fetch: Fetch) -> tuple[list[Path], list[str], list[str]]:
    """The tarballs to publish, the ones skipped, and the problems: each against the integrity npm has for its package's
    version, read from the package.json inside it."""
    new: list[Path] = []
    skipped: list[str] = []
    problems: list[str] = []
    for path in sorted(folder.glob("*.tgz")):
        with tarfile.open(path, "r:gz") as archive:
            member = archive.extractfile("package/package.json")
            assert member is not None
            manifest = cast(dict[str, Any], json.load(member))
        name, version = str(manifest["name"]), str(manifest["version"])
        answer = fetch(f"{NPM}/{urllib.parse.quote(name, safe='@')}/{version}")
        ours = "sha512-" + base64.b64encode(hashlib.sha512(path.read_bytes()).digest()).decode()
        if answer is None:
            new.append(path)
            continue
        theirs = cast(dict[str, Any], answer.get("dist") or {}).get("integrity")
        if theirs == ours:
            skipped.append(f"{path.name}: on npm already, the same file: skipped")
        else:
            problems.append(f"{path.name}: npm has another tarball as {name}@{version} ({theirs}, this one's {ours})")
    return new, skipped, problems


def main(argv: list[str] | None = None, fetch: Fetch = fetch_json) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("registry", choices=["pypi", "npm"])
    parser.add_argument("folder", type=Path, help="the files the release uploads (dist/python/ or dist/npm/)")
    args = parser.parse_args(argv)
    label = "PyPI" if args.registry == "pypi" else "npm"
    if not args.folder.is_dir() or not any(args.folder.iterdir()):
        print(f"{args.folder}: nothing to publish", file=sys.stderr)
        return 1
    try:
        new, skipped, problems = (pypi_files if args.registry == "pypi" else npm_files)(args.folder, fetch)
    except (urllib.error.URLError, OSError, ValueError) as error:
        print(f"can't ask {label} what it has: {error}", file=sys.stderr)
        return 1
    for line in skipped:
        print(line, file=sys.stderr)
    if problems:
        for problem in problems:
            print(problem, file=sys.stderr)
        print(
            f"Nothing was uploaded: a version on {label} is final, so this release can't replace it.", file=sys.stderr
        )
        return 1
    for path in new:
        print(path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
