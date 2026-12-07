"""`docs/self-hosting.md` against the code (part C plan, Task 11): every `OPEN_SCHEDULER_*` name the page gives is one
the app reads, every setting the app reads is on the page, and every `open-scheduler app|admin …` command it gives is
registered. The app's own test, so the library's never imports the app."""

import re
from pathlib import Path

from open_scheduler.cli import CliCommands
from open_scheduler.server import SettingsError
from open_scheduler_app.cli import extend
from open_scheduler_app.settings import describe, read_app_settings

PAGE = Path(__file__).resolve().parents[3] / "docs" / "self-hosting.md"
NAME = re.compile(r"\bOPEN_SCHEDULER_[A-Z0-9_]+\b")
COMMAND = re.compile(r"\bopen-scheduler ((?:app|admin) [a-z][a-z0-9-]*)")
BASE = {"OPEN_SCHEDULER_DATA_DIR": "/srv/open-scheduler"}


def answers(name: str) -> list[str]:
    try:
        return read_app_settings({**BASE, name: "x"})[1]
    except SettingsError as error:
        return error.problems


def test_every_setting_on_the_page_is_read() -> None:
    named = set(NAME.findall(PAGE.read_text(encoding="utf-8")))
    unknown = [name for name in sorted(named) if any(f"{name} isn't" in text for text in answers(name))]
    assert unknown == []


def test_every_setting_the_app_reads_is_on_the_page() -> None:
    text = PAGE.read_text(encoding="utf-8")
    settings = read_app_settings(BASE)[0]
    missing = [name for name, _ in describe(settings) if f"`{name}`" not in text]
    assert missing == []


def test_every_command_on_the_page_is_registered() -> None:
    commands = CliCommands()
    extend(commands)
    registered = {" ".join(command.path) for command in commands.commands}
    given = set(COMMAND.findall(PAGE.read_text(encoding="utf-8")))
    assert given and given <= registered, given - registered
    assert registered <= given, registered - given  # and the page shows them all


def test_the_proxy_must_set_the_forwarded_header_itself() -> None:
    """Review M12: a proxy that passes on a client's own `X-Forwarded-For` lets the client choose its address, and
    with it the throttling keys its guesses count against. The page says to set the header in the proxy."""
    page = PAGE.read_text(encoding="utf-8")
    section = page.split("## Throttling", 1)[1].split("\n## ", 1)[0]
    assert "proxy_set_header X-Forwarded-For $remote_addr" in section
    assert all(len(line) <= 120 for line in section.splitlines())
