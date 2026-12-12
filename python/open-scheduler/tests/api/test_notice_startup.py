"""What an app says at startup about notices (M7 spec §2.4, §2.6): without `get_user`, notices are off; without a
`UserDirectory`, roles given to groups or everyone reach nobody by notice."""

import logging

import pytest

from open_scheduler.api import create_app
from open_scheduler.storage import Database

from ..service.notice_build import DirectoryHost, Host, NoGetUser

OFF = "notices are off"
GROUPS = "UserDirectory"


def said(db: Database, hooks: object, caplog: pytest.LogCaptureFixture, *, disabled: tuple[str, ...] = ()) -> str:
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        create_app(
            db,
            hooks,  # pyright: ignore[reportArgumentType]
            load_entry_points=False,
            run_jobs=False,
            disabled_plugins=disabled,
        )
    return "\n".join(r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING)


def test_hooks_without_get_user_say_notices_are_off(db: Database, caplog: pytest.LogCaptureFixture) -> None:
    warned = said(db, NoGetUser(), caplog)
    assert OFF in warned and "get_user" in warned and GROUPS not in warned


def test_hooks_without_a_directory_say_groups_reach_nobody(db: Database, caplog: pytest.LogCaptureFixture) -> None:
    warned = said(db, Host(), caplog)
    assert GROUPS in warned and OFF not in warned


def test_a_directory_says_nothing(db: Database, caplog: pytest.LogCaptureFixture) -> None:
    assert said(db, DirectoryHost(), caplog) == ""


@pytest.mark.parametrize("hooks", [NoGetUser(), Host()], ids=["no-get-user", "no-directory"])
def test_with_the_notices_plugin_off_nothing_is_said(
    db: Database, hooks: object, caplog: pytest.LogCaptureFixture
) -> None:
    """The warnings hold while the notices plugin runs (spec §2.4); switched off, they would mislead."""
    warned = said(db, hooks, caplog, disabled=("notices",))
    assert OFF not in warned and GROUPS not in warned
