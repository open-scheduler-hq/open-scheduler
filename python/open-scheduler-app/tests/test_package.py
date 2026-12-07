"""The package and its place in the workspace (M7 part C plan, Task 1)."""

from importlib.metadata import version

import open_scheduler
import open_scheduler_app

from .conftest import Secrets


def test_the_app_and_the_library_move_together() -> None:
    assert open_scheduler_app.__version__ == open_scheduler.__version__
    assert version("open-scheduler-app") == version("open-scheduler") == open_scheduler.__version__


def test_the_secret_recorder_finds_a_logged_secret() -> None:
    recorded = Secrets()
    recorded.secret("hunter2-hunter2")
    recorded.secret("abc")  # too short to look for
    recorded.allow_line("enter the code")
    lines = ["signed in", "password hunter2-hunter2 wrong", "enter the code: hunter2-hunter2", "abc"]
    assert recorded.leaks(lines) == ["password hunter2-hunter2 wrong"]
