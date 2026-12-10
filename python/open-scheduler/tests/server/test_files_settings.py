"""The engine's file settings (M8 spec §6.1; part E plan decision 9 and the S3 ruling): off by default, a directory
for `local`, a bucket for `s3`, keys from files, the 20 MiB cap, the store each builds, and `--check`'s view."""

from pathlib import Path

import pytest

from open_scheduler.files import LocalFiles, S3Files
from open_scheduler.server.settings import SettingsError, describe, read_settings

P = "OPEN_SCHEDULER_"
MiB = 1024 * 1024


def read(environ: dict[str, str], **given: str):
    found = read_settings({**environ, **{P + name: text for name, text in given.items()}})
    assert found.warnings == []
    return found.settings


def problems(environ: dict[str, str], **given: str) -> str:
    with pytest.raises(SettingsError) as raised:
        read_settings({**environ, **{P + name: text for name, text in given.items()}})
    return "\n".join(raised.value.problems)


def test_files_are_off_by_default(minimal: dict[str, str]) -> None:
    found = read(minimal)
    assert found.files.kind == "off"
    assert found.files.store() is None
    assert found.files.max_file_bytes == 5 * MiB
    shown = dict(describe(found))
    assert shown[P + "FILES"] == "off"
    assert shown[P + "MAX_FILE_BYTES"] == str(5 * MiB)


def test_local_needs_a_directory_and_builds_its_store(minimal: dict[str, str], tmp_path: Path) -> None:
    assert f"{P}FILES_DIR" in problems(minimal, FILES="local")
    found = read(minimal, FILES="local", FILES_DIR=str(tmp_path / "files"), MAX_FILE_BYTES=str(20 * MiB))
    assert isinstance(found.files.store(), LocalFiles)
    assert found.files.max_file_bytes == 20 * MiB
    assert dict(describe(found))[P + "FILES_DIR"] == str(tmp_path / "files")


def test_s3_needs_a_bucket_and_keys(minimal: dict[str, str], monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"):
        monkeypatch.delenv(name, raising=False)
    said = problems(minimal, FILES="s3")
    assert f"{P}S3_BUCKET" in said
    assert f"{P}S3_ACCESS_KEY_ID" in said
    assert f"{P}S3_SECRET_ACCESS_KEY" in problems(minimal, FILES="s3", S3_BUCKET="pics", S3_ACCESS_KEY_ID="id")


def test_s3_keys_come_from_files_and_stay_hidden(minimal: dict[str, str], tmp_path: Path) -> None:
    secret = tmp_path / "secret"
    secret.write_text("s3cr3t-value\n")
    found = read(
        minimal,
        FILES="s3",
        S3_BUCKET="pics",
        S3_ENDPOINT_URL="http://minio.example.test:9000",
        S3_REGION="eu-central-1",
        S3_PREFIX="open-scheduler/",
        S3_ACCESS_KEY_ID="id",
        S3_SECRET_ACCESS_KEY_FILE=str(secret),
    )
    store = found.files.store()
    assert isinstance(store, S3Files)
    assert (store.bucket, store.region, store.prefix) == ("pics", "eu-central-1", "open-scheduler/")
    assert store.url("k") == "http://minio.example.test:9000/pics/k"
    shown = dict(describe(found))
    assert shown[P + "S3_SECRET_ACCESS_KEY"] == "***"
    assert "s3cr3t" not in repr(found) + str(shown)


def test_s3_takes_aws_variables_when_its_own_are_unset(minimal: dict[str, str]) -> None:
    found = read({**minimal, "AWS_ACCESS_KEY_ID": "a", "AWS_SECRET_ACCESS_KEY": "b"}, FILES="s3", S3_BUCKET="pics")
    assert found.files.credentials is None
    assert dict(describe(found))[P + "S3_ACCESS_KEY_ID"] == "(from AWS_ACCESS_KEY_ID)"


@pytest.mark.parametrize("given", ["0", str(20 * MiB + 1), "5MB", "-1"])
def test_the_file_limit_is_one_byte_to_twenty_mib(minimal: dict[str, str], given: str) -> None:
    assert f"{P}MAX_FILE_BYTES" in problems(minimal, MAX_FILE_BYTES=given)


def test_an_unknown_kind_is_refused(minimal: dict[str, str]) -> None:
    assert f"{P}FILES" in problems(minimal, FILES="nfs")


def test_a_directory_that_cant_be_written_fails_at_start(minimal: dict[str, str], tmp_path: Path) -> None:
    blocked = tmp_path / "file-not-dir"
    blocked.write_text("")
    found = read(minimal, FILES="local", FILES_DIR=str(blocked / "files"))
    with pytest.raises(ValueError, match="FILES_DIR"):
        found.files.store()
