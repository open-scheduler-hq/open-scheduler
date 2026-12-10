"""Where pictures are kept, from the environment (M8 spec §6.1; part E plan decision 9 and the S3 ruling): read by the
engine's settings, the standalone worker and the app, so all three build the same store.

`OPEN_SCHEDULER_FILES` is `off` (the engine's default: it has no data directory), `local` with
`OPEN_SCHEDULER_FILES_DIR`, or `s3` with `OPEN_SCHEDULER_S3_BUCKET` and, optionally, `_ENDPOINT_URL`, `_REGION`,
`_PREFIX`, and the keys `_ACCESS_KEY_ID` and `_SECRET_ACCESS_KEY` (secrets, also from `<name>_FILE`), else
`AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. `OPEN_SCHEDULER_MAX_FILE_BYTES` is 1 byte to 20 MiB."""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final

from .env import EnvError, secret, value
from .files import FileStore, LocalFiles, S3Files
from .service.files import DEFAULT_MAX_FILE_BYTES, MAX_FILE_BYTES

__all__ = ["FILE_NAMES", "FILE_SECRETS", "KINDS", "FileSettings", "describe_files", "read_files"]

PREFIX: Final = "OPEN_SCHEDULER_"
KINDS: Final = ("off", "local", "s3")
FILE_SECRETS: Final = ("S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY")
FILE_NAMES: Final = (
    "FILES",
    "FILES_DIR",
    "S3_BUCKET",
    "S3_ENDPOINT_URL",
    "S3_REGION",
    "S3_PREFIX",
    *FILE_SECRETS,
    "MAX_FILE_BYTES",
)
"""The variables, without the prefix; those in `FILE_SECRETS` may also come from `<name>_FILE`."""


@dataclass(frozen=True)
class FileSettings:
    kind: str = "off"
    directory: str | None = None
    bucket: str | None = None
    endpoint_url: str | None = None
    region: str | None = None
    prefix: str = ""
    credentials: tuple[str, str] | None = None
    """The keys given as settings; None: `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`."""
    max_file_bytes: int = DEFAULT_MAX_FILE_BYTES

    def __repr__(self) -> str:
        return f"FileSettings(kind={self.kind!r}, directory={self.directory!r}, bucket={self.bucket!r})"

    def store(self) -> FileStore | None:
        """The store these settings name, or None for `off`. `ValueError` naming the variable when it can't work: a
        directory that can't be written, S3 without keys."""
        if self.kind == "local":
            assert self.directory is not None
            try:
                return LocalFiles(self.directory)
            except ValueError as error:
                raise ValueError(f"{PREFIX}FILES_DIR: {error}") from error
        if self.kind == "s3":
            assert self.bucket is not None
            try:
                return S3Files(
                    self.bucket,
                    endpoint_url=self.endpoint_url,
                    region=self.region,
                    prefix=self.prefix,
                    credentials=self.credentials,
                )
            except ValueError as error:
                raise ValueError(f"{PREFIX}S3_ACCESS_KEY_ID: {error}") from error
        return None


def _bytes(text: str) -> int:
    if not text.isdigit() or not 1 <= int(text) <= MAX_FILE_BYTES:
        raise ValueError(f"write a number of bytes, 1 to {MAX_FILE_BYTES} (20 MiB), not {text!r}")
    return int(text)


def read_files(
    environ: Mapping[str, str], *, default: str = "off", default_dir: str | None = None
) -> tuple[FileSettings, list[str]]:
    """The file settings in `environ` and the problems with them, each naming its variable. `default` and
    `default_dir`: what a host keeps without `OPEN_SCHEDULER_FILES` (the app: `local` in its data directory)."""
    problems: list[str] = []

    def text(name: str, *, hidden: bool = False) -> str | None:
        try:
            return (secret if hidden else value)(environ, PREFIX + name)
        except EnvError as error:
            problems.append(str(error))
            return None

    kind = text("FILES") or default
    if kind not in KINDS:
        problems.append(f"{PREFIX}FILES: write off, local or s3, not {kind!r}")
        kind = "off"
    limit = DEFAULT_MAX_FILE_BYTES
    given_limit = text("MAX_FILE_BYTES")
    if given_limit is not None:
        try:
            limit = _bytes(given_limit)
        except ValueError as error:
            problems.append(f"{PREFIX}MAX_FILE_BYTES: {error}")
    directory = text("FILES_DIR") or (default_dir if kind == "local" else None)
    if kind == "local" and directory is None:
        problems.append(f"{PREFIX}FILES_DIR is required with {PREFIX}FILES=local: the directory the files go in")
    bucket = text("S3_BUCKET")
    access, secret_key = text("S3_ACCESS_KEY_ID", hidden=True), text("S3_SECRET_ACCESS_KEY", hidden=True)
    credentials = (access, secret_key) if access and secret_key else None
    if kind == "s3":
        if bucket is None:
            problems.append(f"{PREFIX}S3_BUCKET is required with {PREFIX}FILES=s3")
        if (access is None) != (secret_key is None):
            missing = "S3_SECRET_ACCESS_KEY" if secret_key is None else "S3_ACCESS_KEY_ID"
            problems.append(f"{PREFIX}{missing} is required with the other S3 key")
        elif access is None and not (environ.get("AWS_ACCESS_KEY_ID") and environ.get("AWS_SECRET_ACCESS_KEY")):
            problems.append(
                f"{PREFIX}S3_ACCESS_KEY_ID and {PREFIX}S3_SECRET_ACCESS_KEY are required with {PREFIX}FILES=s3 "
                "(or AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY)"
            )
    found = FileSettings(
        kind=kind,
        directory=directory if kind == "local" else None,
        bucket=bucket if kind == "s3" else None,
        endpoint_url=text("S3_ENDPOINT_URL") if kind == "s3" else None,
        region=text("S3_REGION") if kind == "s3" else None,
        prefix=(text("S3_PREFIX") or "") if kind == "s3" else "",
        credentials=credentials if kind == "s3" else None,
        max_file_bytes=limit,
    )
    return found, problems


def describe_files(files: FileSettings) -> list[tuple[str, str]]:
    """The file settings as `--check` prints them, without the prefix; keys as `***`."""
    shown = [("FILES", files.kind)]
    if files.kind == "local":
        shown.append(("FILES_DIR", files.directory or ""))
    if files.kind == "s3":
        shown += [
            ("S3_BUCKET", files.bucket or ""),
            ("S3_ENDPOINT_URL", files.endpoint_url or "(AWS)"),
            ("S3_REGION", files.region or "us-east-1"),
            ("S3_PREFIX", files.prefix or "(none)"),
            ("S3_ACCESS_KEY_ID", "***" if files.credentials else "(from AWS_ACCESS_KEY_ID)"),
            ("S3_SECRET_ACCESS_KEY", "***" if files.credentials else "(from AWS_SECRET_ACCESS_KEY)"),
        ]
    shown.append(("MAX_FILE_BYTES", str(files.max_file_bytes)))
    return shown
