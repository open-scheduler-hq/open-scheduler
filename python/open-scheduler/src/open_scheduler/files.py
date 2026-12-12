"""Where pictures' bytes live (M8 spec §6.1; part E plan decisions 1–3): a host picks a `FileStore`.

Two ship with the library: `LocalFiles` on a directory, and `S3Files` on any S3-compatible store. `S3Files` speaks
S3's REST API itself (Signature Version 4 over the standard library's HTTP client, as webhooks do), so it needs no
extra: boto3 can't be installed beside the library, whose `holidays` needs a python-dateutil that botocore refuses. A
host that wants boto3's credential chain plugs its own `FileStore` into `create_app(files=…)`.

The library makes every key with `file_key`, so a tenant id, which may be any 1–64-character string, never reaches a
path as it is.
"""

import hashlib
import hmac
import http.client
import os
import re
import tempfile
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol, runtime_checkable
from urllib.parse import quote, urlsplit

_KEY = re.compile(r"^[0-9a-f]{32}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


@runtime_checkable
class FileStore(Protocol):
    """Bytes by key. Files are small (20 MiB at most), so whole bytes rather than streams."""

    def put(self, key: str, data: bytes, content_type: str) -> None:
        """Stores `data` under `key`, replacing what was there."""
        ...

    def open(self, key: str) -> bytes:
        """The bytes under `key`; `KeyError` when there are none."""
        ...

    def delete(self, key: str) -> None:
        """Removes `key`'s bytes; nothing there is fine."""
        ...


def file_key(tenant_id: str, file_id: uuid.UUID) -> str:
    """`<sha256(tenant id)[:32]>/<file id>`: one folder per tenant, whatever characters its id has."""
    return f"{hashlib.sha256(tenant_id.encode()).hexdigest()[:32]}/{file_id}"


def _checked(key: str) -> str:
    if not _KEY.match(key):
        raise ValueError(f"not a file key: {key!r}")
    return key


class LocalFiles:
    """Files in `directory`, one folder per tenant, each written whole through a file beside it."""

    def __init__(self, directory: str | os.PathLike[str]) -> None:
        self.directory = Path(directory)
        try:
            self.directory.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=self.directory, prefix=".probe-"):
                pass
        except OSError as error:
            raise ValueError(f"the files directory {self.directory} isn't writable: {error}") from error

    def _path(self, key: str) -> Path:
        return self.directory / _checked(key)

    def put(self, key: str, data: bytes, content_type: str) -> None:
        path = self._path(key)
        path.parent.mkdir(exist_ok=True)
        # Beside the target, not in /tmp: a read-only root with a tmpfs /tmp can't rename across filesystems.
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".upload-", delete=False) as temporary:
            try:
                temporary.write(data)
                temporary.flush()
                os.fsync(temporary.fileno())
            except BaseException:  # a full disk: the partial file mustn't stay
                Path(temporary.name).unlink(missing_ok=True)
                raise
        try:
            os.replace(temporary.name, path)
        except OSError:
            Path(temporary.name).unlink(missing_ok=True)
            raise

    def open(self, key: str) -> bytes:
        try:
            return self._path(key).read_bytes()
        except FileNotFoundError:
            raise KeyError(key) from None

    def delete(self, key: str) -> None:
        self._path(key).unlink(missing_ok=True)


EMPTY_SHA256 = hashlib.sha256(b"").hexdigest()


def _hmac(key: bytes, text: str) -> bytes:
    return hmac.new(key, text.encode(), hashlib.sha256).digest()


def sign_v4(
    method: str,
    url: str,
    headers: Mapping[str, str],
    payload_sha256: str,
    *,
    access_key: str,
    secret_key: str,
    region: str,
    when: datetime,
    session_token: str | None = None,
    service: str = "s3",
) -> dict[str, str]:
    """The headers that sign a request with AWS Signature Version 4: `headers` with `Host`, `x-amz-date`,
    `x-amz-content-sha256`, the session token if any, and `Authorization`. `url`'s path must be encoded already (S3
    doesn't encode it twice); there's no query."""
    parts = urlsplit(url)
    stamp = when.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")
    signed = {name.lower(): " ".join(value.split()) for name, value in headers.items()}
    signed["host"] = parts.netloc
    signed["x-amz-date"] = stamp
    signed["x-amz-content-sha256"] = payload_sha256
    if session_token:
        signed["x-amz-security-token"] = session_token
    names = sorted(signed)
    canonical = "\n".join(
        [
            method,
            parts.path or "/",
            "",
            "".join(f"{name}:{signed[name]}\n" for name in names),
            ";".join(names),
            payload_sha256,
        ]
    )
    scope = f"{stamp[:8]}/{region}/{service}/aws4_request"
    to_sign = "\n".join(["AWS4-HMAC-SHA256", stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
    key = _hmac(_hmac(_hmac(_hmac(f"AWS4{secret_key}".encode(), stamp[:8]), region), service), "aws4_request")
    signature = hmac.new(key, to_sign.encode(), hashlib.sha256).hexdigest()
    signed["Authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={access_key}/{scope},SignedHeaders={';'.join(names)},Signature={signature}"
    )
    return signed


class S3Files:
    """Files in an S3 bucket, or in any S3-compatible store at `endpoint_url` (MinIO, Garage, Ceph, R2, …), by path
    there and by the bucket's own host name on AWS. Credentials are the arguments, else `AWS_ACCESS_KEY_ID`,
    `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN`."""

    def __init__(
        self,
        bucket: str,
        *,
        endpoint_url: str | None = None,
        region: str | None = None,
        prefix: str = "",
        credentials: tuple[str, str] | None = None,
        timeout: float = 30,
    ) -> None:
        if credentials is None:
            access, secret = os.environ.get("AWS_ACCESS_KEY_ID"), os.environ.get("AWS_SECRET_ACCESS_KEY")
            if not access or not secret:
                raise ValueError("S3 file storage needs credentials: AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY")
            credentials = (access, secret)
            self._token = os.environ.get("AWS_SESSION_TOKEN") or None
        else:
            self._token = None
        self.bucket = bucket
        self.prefix = prefix
        self.region = region or "us-east-1"
        self.endpoint_url = endpoint_url.rstrip("/") if endpoint_url else None
        self._credentials = credentials
        self._timeout = timeout

    def url(self, name: str) -> str:
        """The object `name`'s URL (the bucket's, for "")."""
        path = "/" + quote(name, safe="/-_.~") if name else ""
        if self.endpoint_url:
            return f"{self.endpoint_url}/{quote(self.bucket, safe='')}{path}"
        return f"https://{self.bucket}.s3.{self.region}.amazonaws.com{path or '/'}"

    def signed(self, method: str, url: str, headers: Mapping[str, str], body: bytes) -> dict[str, str]:
        return sign_v4(
            method,
            url,
            headers,
            hashlib.sha256(body).hexdigest() if body else EMPTY_SHA256,
            access_key=self._credentials[0],
            secret_key=self._credentials[1],
            region=self.region,
            when=datetime.now(UTC),
            session_token=self._token,
        )

    def _send(self, method: str, name: str, body: bytes, content_type: str | None = None) -> tuple[int, bytes]:
        url = self.url(name)
        parts = urlsplit(url)
        extra = {"Content-Type": content_type} if content_type else {}
        headers = self.signed(method, url, extra, body)
        headers["Content-Length"] = str(len(body))
        kind = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
        connection = kind(parts.hostname or "", parts.port, timeout=self._timeout)
        try:
            connection.request(method, parts.path or "/", body=body or None, headers=headers)
            answer = connection.getresponse()
            return answer.status, answer.read()
        finally:
            connection.close()

    def _name(self, key: str) -> str:
        return self.prefix + _checked(key)

    def put(self, key: str, data: bytes, content_type: str) -> None:
        status, text = self._send("PUT", self._name(key), data, content_type)
        if status >= 300:
            raise OSError(f"S3 PUT answered {status}: {text[:200]!r}")

    def open(self, key: str) -> bytes:
        status, data = self._send("GET", self._name(key), b"")
        if status == 404:
            raise KeyError(key)
        if status >= 300:
            raise OSError(f"S3 GET answered {status}: {data[:200]!r}")
        return data

    def delete(self, key: str) -> None:
        status, text = self._send("DELETE", self._name(key), b"")
        if status >= 300 and status != 404:
            raise OSError(f"S3 DELETE answered {status}: {text[:200]!r}")
