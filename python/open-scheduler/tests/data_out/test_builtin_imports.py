"""The built-in data-out plugins use the library as any plugin does (M4 spec §2.1): their modules import only
`open_scheduler.plugins`, `.errors`, `.schemas`, `.hooks`, `.storage` and their own package."""

import ast
from pathlib import Path

import open_scheduler.data_out

PACKAGE = "open_scheduler.data_out"
ALLOWED = {
    "open_scheduler.plugins",
    "open_scheduler.errors",
    "open_scheduler.schemas",
    "open_scheduler.hooks",
    "open_scheduler.storage",
}


def imported(source: str, package: str = PACKAGE) -> set[str]:
    """The modules a module of `package` imports, its relative imports resolved."""
    found: set[str] = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            found |= {alias.name for alias in node.names}
        elif isinstance(node, ast.ImportFrom):
            if not node.level:
                found.add(node.module or "")
                continue
            parts = package.split(".")
            base = ".".join(parts[: len(parts) - node.level + 1])
            if node.module:
                found.add(f"{base}.{node.module}")
            else:  # `from . import x`: x is a module of `base`, or a name in it
                found |= {f"{base}.{alias.name}" for alias in node.names}
    return found


def allowed(module: str) -> bool:
    if not (module == "open_scheduler" or module.startswith("open_scheduler.")):
        return True  # the standard library and third-party packages
    return module in ALLOWED or module.startswith(f"{PACKAGE}.") or module == PACKAGE


def test_the_walk_resolves_relative_imports() -> None:
    source = "\n".join(
        [
            "import json",
            "from ..service import x",
            "import open_scheduler.api",
            "from . import csv_format",
            "from .. import errors",
        ]
    )
    assert imported(source) == {
        "json",
        "open_scheduler.service",
        "open_scheduler.api",
        "open_scheduler.data_out.csv_format",
        "open_scheduler.errors",
    }
    assert [m for m in sorted(imported(source)) if not allowed(m)] == ["open_scheduler.api", "open_scheduler.service"]


def test_the_data_out_modules_import_only_what_a_plugin_may() -> None:
    folder = Path(open_scheduler.data_out.__file__).parent
    modules = sorted(folder.rglob("*.py"))  # the migrations too (review I4)
    assert {"csv_format.py", "csv_plugin.py", "0001_feeds.py"} <= {path.name for path in modules}
    for path in modules:
        package = ".".join([PACKAGE, *path.parent.relative_to(folder).parts])
        refused = sorted(m for m in imported(path.read_text(encoding="utf-8"), package) if not allowed(m))
        assert refused == [], f"{path.relative_to(folder)} imports {refused}"
