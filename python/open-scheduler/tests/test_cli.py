"""The `open-scheduler` command (spec §4.3, §5.7)."""

import json
from pathlib import Path

import pytest
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, inspect

from open_scheduler import __version__
from open_scheduler.api import openapi_document
from open_scheduler.cli import ENV_URL, main
from open_scheduler.storage.migrate import alembic_config


def test_openapi_prints_the_document(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["openapi"]) == 0
    printed = capsys.readouterr().out
    assert json.loads(printed) == openapi_document()
    assert printed.endswith("}\n")


def test_db_upgrade_creates_the_tables_and_can_run_again(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    assert main(["db", "upgrade", "--url", url]) == 0
    assert f"revision {ScriptDirectory.from_config(alembic_config()).get_current_head()}" in capsys.readouterr().out
    assert main(["db", "upgrade", "--url", url]) == 0
    engine = create_engine(url)
    try:
        tables = set(inspect(engine).get_table_names())
    finally:
        engine.dispose()
    assert {"os_workspace", "os_booking", "os_alembic_version"} <= tables


def test_db_upgrade_reads_the_url_from_the_environment(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV_URL, f"sqlite:///{tmp_path / 'env.db'}")
    assert main(["db", "upgrade"]) == 0
    assert (tmp_path / "env.db").exists()


def test_db_upgrade_without_a_url_is_a_usage_error(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv(ENV_URL, raising=False)
    with pytest.raises(SystemExit) as exit_:
        main(["db", "upgrade"])
    assert exit_.value.code == 2
    assert ENV_URL in capsys.readouterr().err


def test_version(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exit_:
        main(["--version"])
    assert exit_.value.code == 0
    assert __version__ in capsys.readouterr().out
