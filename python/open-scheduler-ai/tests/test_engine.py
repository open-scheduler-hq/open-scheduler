"""The engine with the AI plugin installed (M9 part A, Task 3): its settings are the plugin's to check."""

from pathlib import Path

import pytest

from open_scheduler.server.app import checked_server
from open_scheduler.server.settings import read_settings


def engine_environ(tmp_path: Path, **given: str) -> dict[str, str]:
    return {
        "OPEN_SCHEDULER_DATABASE_URL": f"sqlite:///{tmp_path / 'engine.db'}",
        "OPEN_SCHEDULER_JWT_ISSUER": "https://id.example",
        "OPEN_SCHEDULER_JWT_AUDIENCE": "open-scheduler",
        "OPEN_SCHEDULER_JWT_JWKS_URL": "https://id.example/jwks",
        **{f"OPEN_SCHEDULER_{name}": value for name, value in given.items()},
    }


def test_the_engine_doesnt_warn_of_the_plugins_names(tmp_path: Path) -> None:
    found = read_settings(engine_environ(tmp_path, AI_PROVIDER="anthropic", AI_FEATURES="booking"))
    assert found.warnings == []


def test_a_misspelt_name_keeps_the_engine_from_starting(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    environ = engine_environ(tmp_path, AI_FEATUERS="setup")
    for name, value in environ.items():
        monkeypatch.setenv(name, value)
    app, problems = checked_server(read_settings(environ).settings)
    assert app is None
    assert len(problems) == 1 and "OPEN_SCHEDULER_AI_FEATUERS isn't a setting of the AI plugin" in problems[0]
