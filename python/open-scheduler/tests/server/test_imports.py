"""The engine's app without uvicorn (part B plan, Task 4): a host runs it under its own ASGI server, so only `serve`
needs the `server` extra; and the library never imports the engine at module level."""

import ast
import subprocess
import sys
import textwrap
from pathlib import Path

import open_scheduler

PACKAGE = Path(open_scheduler.__file__).parent

WITHOUT_UVICORN = """
    import sys

    class NoUvicorn:
        def find_spec(self, name, path=None, target=None):
            if name == "uvicorn" or name.startswith("uvicorn."):
                raise ImportError(f"No module named {name!r} (hidden by the test)")
            return None

    sys.meta_path.insert(0, NoUvicorn())
"""


def test_the_app_builds_without_uvicorn(tmp_path: Path) -> None:
    code = f"""
        from open_scheduler.server.app import create_server
        from open_scheduler.server.settings import read_settings
        environ = {{
            "OPEN_SCHEDULER_DATABASE_URL": "sqlite:///{tmp_path / "engine.db"}",
            "OPEN_SCHEDULER_JWT_ISSUER": "https://login.example.com",
            "OPEN_SCHEDULER_JWT_AUDIENCE": "open-scheduler",
            "OPEN_SCHEDULER_JWT_SECRET": "s" * 32,
        }}
        create_server(read_settings(environ).settings)
        assert "uvicorn" not in sys.modules
        print("ok")
    """
    script = textwrap.dedent(WITHOUT_UVICORN) + textwrap.dedent(code)
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=60, check=False)
    assert done.stdout.strip() == "ok", done.stderr


def _imports_the_engine(node: ast.stmt, module: str) -> bool:
    if isinstance(node, ast.Import):
        return any(alias.name.startswith("open_scheduler.server") for alias in node.names)
    if isinstance(node, ast.ImportFrom):
        if node.level == 0:
            return (node.module or "").startswith("open_scheduler.server")
        # A relative import: resolve it against the importing module's package.
        package = module.split(".")[: -node.level]
        target = ".".join([*package, *(node.module.split(".") if node.module else [])])
        if target == "open_scheduler":
            return any(alias.name == "server" for alias in node.names)
        return target.startswith("open_scheduler.server")
    return False


def test_no_module_outside_the_engine_imports_it_at_module_level() -> None:
    """At module level: `cli.py` imports `serve` inside its command, as it does the worker."""
    found: list[str] = []
    for path in sorted(PACKAGE.rglob("*.py")):
        relative = path.relative_to(PACKAGE.parent)
        if relative.parts[:2] == ("open_scheduler", "server"):
            continue
        module = ".".join(relative.with_suffix("").parts)
        if module.endswith(".__init__"):
            module = module.removesuffix(".__init__") + ".__init__"  # a package's relative imports start at itself
        tree = ast.parse(path.read_text(encoding="utf-8"))
        statements = [*tree.body]
        for node in tree.body:  # `if TYPE_CHECKING:` and `try:` blocks are module level too
            if isinstance(node, ast.If | ast.Try):
                statements += [*node.body, *getattr(node, "orelse", [])]
        found += [f"{relative}:{node.lineno}" for node in statements if _imports_the_engine(node, module)]
    assert found == []
