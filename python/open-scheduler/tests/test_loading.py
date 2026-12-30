"""What the `open-scheduler` command loads before it knows what to do, in a process of its own."""

import os
import subprocess
import sys

import pytest


@pytest.mark.parametrize("command", ["--version", "--help", "db --help", "worker --help", "serve --help", "db upgrade"])
def test_a_command_that_only_says_something_loads_no_package(command: str) -> None:
    """SQLAlchemy and pydantic took most of its time. Without the installed extensions, which import what they like."""
    script = """
import importlib.metadata, os, sys
importlib.metadata.entry_points = lambda **_: []
had = set(sys.modules)
from open_scheduler.__main__ import run
sys.argv = ["open-scheduler", *sys.argv[1:]]
try:
    run()
finally:
    # Python's own are those of its list, and what lies beside them: 3.15 has a module that its list doesn't name.
    own = {name for name, module in sys.modules.items()
           if os.path.dirname(getattr(module, "__file__", None) or "") == os.path.dirname(os.__file__)}
    own |= sys.stdlib_module_names
    loaded = {name for name in set(sys.modules) - had if name.partition(".")[0] not in own}
    print("loaded:", *sorted(loaded), file=sys.stderr)
"""
    env = {name: value for name, value in os.environ.items() if not name.startswith("OPEN_SCHEDULER_")}
    env["PYTHON_COLORS"] = "0"  # Python 3.14 and newer color a usage error, in CI too (FORCE_COLOR)
    done = subprocess.run(
        [sys.executable, "-c", script, *command.split()],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    said, _, loaded = done.stderr.rpartition("loaded: ")
    assert loaded.split() == [
        "open_scheduler",
        "open_scheduler.__main__",
        "open_scheduler.cli",
        "open_scheduler.env",
        "open_scheduler.stopping",
    ]
    if command == "db upgrade":
        assert done.returncode == 2 and "db upgrade needs --url" in said
    else:
        assert (done.returncode, said) == (0, "")
