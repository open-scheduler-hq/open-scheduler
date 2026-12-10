"""Pictures (M8 spec §6.1; part E plan decisions 6–10): `POST /v1/files` takes one as the raw body, told by its bytes;
`GET /v1/files/{id}` serves it as a picture and nothing else."""

import uuid
from typing import Any, Final

from fastapi import Request, Response
from starlette.concurrency import run_in_threadpool

from ...errors import RequestTooLarge, UnsupportedMediaType
from ...schemas import FileOut
from ..routing import RAW_BODY, Session, if_none_match, make_router, problems, scheduler_of

__all__ = ["files"]

files = make_router("files")

ACCEPTED: Final = ("image/png", "image/jpeg", "image/webp", "application/octet-stream")
"""What `POST /v1/files` takes as `Content-Type`: none a form can send without a preflight (decision 6)."""
CACHE: Final = "private, max-age=86400"
_BINARY = {"schema": {"type": "string", "format": "binary"}}
_UPLOAD: dict[str, Any] = {
    RAW_BODY: True,
    "requestBody": {"required": True, "content": {media_type: _BINARY for media_type in ACCEPTED}},
}
_PICTURE = {
    200: {
        "description": "The picture, with `nosniff` and a sandbox.",
        "content": {media_type: _BINARY for media_type in ACCEPTED[:3]},
    },
    304: {"description": "Not modified: `If-None-Match` names the file's `ETag`."},
}


def _too_large(limit: int) -> RequestTooLarge:
    error = RequestTooLarge(limit, code="files.too_large")
    error.headers["Connection"] = "close"  # the rest of the body isn't read
    return error


@files.post("/files", status_code=201, responses=problems(413, 415, 429, 501, 503), openapi_extra=_UPLOAD)
async def upload_file(request: Request, s: Session) -> FileOut:
    """Keep a picture, sent as the raw body (PNG, JPEG or WebP, told by its bytes; at most the server's
    `max_file_bytes`, 5 MiB unless the host says otherwise). `tenant.admin`, checked before the body is read. 415
    `files.content_type` for a type other than the three or `application/octet-stream`; 422 `files.not_an_image`,
    `files.dimensions`; 413 `files.too_large`; 429 `files.too_many`; 501 `files.unsupported` when the server keeps no
    files; 503 `files.store_failed`."""
    await run_in_threadpool(s.files.may_upload)
    media_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if media_type not in ACCEPTED:
        raise UnsupportedMediaType(
            "send the picture as image/png, image/jpeg, image/webp or application/octet-stream",
            code="files.content_type",
        )
    limit = scheduler_of(request).max_file_bytes
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > limit:
        raise _too_large(limit)
    chunks: list[bytes] = []
    received = 0
    async for chunk in request.stream():  # counted as it comes, for hosts that mount the API without a body limit
        received += len(chunk)
        if received > limit:
            raise _too_large(limit)
        chunks.append(chunk)
    return await run_in_threadpool(s.files.create, b"".join(chunks))


@files.get("/files/{file_id}", response_class=Response, responses={**_PICTURE, **problems(501, 503)})
def read_file(file_id: uuid.UUID, request: Request, s: Session) -> Response:
    """A picture's bytes, for any user of the tenant, as its own type with `X-Content-Type-Options: nosniff`,
    `Content-Security-Policy: sandbox` and an `ETag`; 404 `files.not_found`; 501 `files.unsupported`."""
    made = s.files.get(file_id)
    headers = {
        "ETag": f'"{made.sha256[:32]}"',
        "Cache-Control": CACHE,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
        "Content-Disposition": "inline",
    }
    if if_none_match(request, headers["ETag"]):
        return Response(status_code=304, headers={"ETag": headers["ETag"], "Cache-Control": CACHE})
    return Response(s.files.content(made), media_type=made.content_type, headers=headers)
