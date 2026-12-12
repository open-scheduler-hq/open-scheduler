"""The file stores' one contract (M8 spec §6.1; part E plan decisions 1–3): local disk, and S3 against moto's server.

moto runs in an environment of its own (`uvx`): it can't share the workspace's, whose python-dateutil it pins below
what `holidays` needs (the part E ledger's S3 ruling).
"""

import os
import shutil
import socket
import stat
import subprocess
import time
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.files import FileStore, LocalFiles, S3Files, file_key, sign_v4

KEY = file_key("acme", uuid.UUID("0193a0a0-0000-7000-8000-000000000001"))


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


@pytest.fixture(scope="session")
def moto_endpoint(tmp_path_factory: pytest.TempPathFactory) -> Iterator[str]:
    uvx = shutil.which("uvx")
    if uvx is None:
        if os.environ.get("CI"):
            pytest.fail("the S3 tests need uvx to run moto's server")
        pytest.skip("uvx isn't installed: moto's server can't run")
    deadline = time.monotonic() + 120  # the first run installs moto
    output = ""
    for _ in range(3):  # a port that was free when picked may be taken by the time moto binds it
        port = _free_port()
        log = tmp_path_factory.mktemp("moto") / "server.log"  # a file: a pipe nobody reads would fill and stall it
        server = subprocess.Popen(
            [uvx, "--from", "moto[server]>=5", "moto_server", "-H", "127.0.0.1", "-p", str(port)],
            stdout=subprocess.DEVNULL,
            stderr=log.open("w"),
        )
        while server.poll() is None and time.monotonic() < deadline:
            try:
                socket.create_connection(("127.0.0.1", port), timeout=1).close()
            except OSError:
                time.sleep(0.2)
                continue
            try:
                yield f"http://127.0.0.1:{port}"
            finally:
                server.terminate()
                server.wait(timeout=10)
            return
        server.kill()
        server.wait(timeout=10)
        output = log.read_text(errors="replace")[-2000:]
    pytest.fail(f"moto's server didn't start: {output}")


def _s3(endpoint: str) -> S3Files:
    store = S3Files(
        f"os-test-{uuid.uuid4().hex[:12]}",
        endpoint_url=endpoint,
        region="us-east-1",
        prefix="pictures/",
        credentials=("test", "test"),
    )
    store._send("PUT", "", b"")  # pyright: ignore[reportPrivateUsage]  # the bucket
    return store


@pytest.fixture(params=["local", "s3"])
def store(request: pytest.FixtureRequest, tmp_path: Path) -> FileStore:
    if request.param == "local":
        return LocalFiles(tmp_path / "files")
    return _s3(request.getfixturevalue("moto_endpoint"))


def test_put_open_delete(store: FileStore) -> None:
    store.put(KEY, b"\x89PNG bytes", "image/png")
    assert store.open(KEY) == b"\x89PNG bytes"
    store.put(KEY, b"replaced", "image/png")
    assert store.open(KEY) == b"replaced"
    store.delete(KEY)
    with pytest.raises(KeyError):
        store.open(KEY)


def test_an_absent_key(store: FileStore) -> None:
    with pytest.raises(KeyError):
        store.open(KEY)
    store.delete(KEY)  # nothing to delete is fine


def test_keys_of_two_tenants_differ(store: FileStore) -> None:
    same = uuid.uuid4()
    store.put(file_key("acme", same), b"acme's", "image/png")
    store.put(file_key("globex", same), b"globex's", "image/png")
    assert store.open(file_key("acme", same)) == b"acme's"
    assert store.open(file_key("globex", same)) == b"globex's"


def test_local_files_refuse_a_key_they_didnt_make(tmp_path: Path) -> None:
    files = LocalFiles(tmp_path)
    for bad in ("../x", "/etc/passwd", "a\\b", "a/../../b", "acme/" + str(uuid.uuid4()), "", "x" * 32):
        with pytest.raises(ValueError):
            files.put(bad, b"x", "image/png")


def test_local_files_write_through_a_file_beside_the_target(tmp_path: Path) -> None:
    files = LocalFiles(tmp_path)
    files.put(KEY, b"whole", "image/png")
    directory = tmp_path / KEY.split("/")[0]
    assert [path.name for path in directory.iterdir()] == [KEY.split("/")[1]]


def test_a_write_that_fails_leaves_no_partial_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A full disk: the half-written `.upload-*` file goes too, rather than making the disk fuller."""
    files = LocalFiles(tmp_path)

    def full(fd: int) -> None:
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(os, "fsync", full)
    with pytest.raises(OSError, match="No space"):
        files.put(KEY, b"half", "image/png")
    assert list((tmp_path / KEY.split("/")[0]).iterdir()) == []


def test_local_files_say_when_the_directory_isnt_writable(tmp_path: Path) -> None:
    locked = tmp_path / "locked"
    locked.mkdir()
    locked.chmod(stat.S_IRUSR | stat.S_IXUSR)
    try:
        if os.access(locked, os.W_OK):  # running as root: nothing to prove
            pytest.skip("the directory stays writable for this user")
        with pytest.raises(ValueError, match="writable"):
            LocalFiles(locked)
    finally:
        locked.chmod(stat.S_IRWXU)


@settings(max_examples=200)
@given(st.text(min_size=1, max_size=64))
def test_any_tenant_id_gives_a_safe_key(tenant: str) -> None:
    key = file_key(tenant, uuid.UUID(int=7))
    head, tail = key.split("/")
    assert len(head) == 32 and all(c in "0123456789abcdef" for c in head)
    assert tail == str(uuid.UUID(int=7))


def test_signature_v4_matches_aws_published_example() -> None:
    """AWS's "GET Object" example of Signature Version 4 for S3 (its documentation's fixed keys, date and answer)."""
    headers = sign_v4(
        "GET",
        "https://examplebucket.s3.amazonaws.com/test.txt",
        {"Range": "bytes=0-9"},
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        access_key="AKIAIOSFODNN7EXAMPLE",
        secret_key="wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        region="us-east-1",
        when=datetime(2013, 5, 24, tzinfo=UTC),
    )
    assert headers["Authorization"] == (
        "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,"
        "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,"
        "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
    )


def test_s3_takes_the_usual_aws_variables(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "from-env")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "secret")
    monkeypatch.setenv("AWS_SESSION_TOKEN", "token")
    store = S3Files("bucket", region="eu-central-1")
    assert store.url("abc/def") == "https://bucket.s3.eu-central-1.amazonaws.com/abc/def"
    signed = store.signed("GET", store.url("abc/def"), {}, b"")
    assert signed["Authorization"].startswith("AWS4-HMAC-SHA256 Credential=from-env/")
    assert signed["x-amz-security-token"] == "token"


def test_s3_without_credentials_says_so(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    with pytest.raises(ValueError, match="AWS_ACCESS_KEY_ID"):
        S3Files("bucket", region="eu-central-1")
