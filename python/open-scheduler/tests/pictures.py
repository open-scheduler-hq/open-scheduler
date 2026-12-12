"""Small pictures made by code for the tests: a PNG, a JPEG and a WebP as their formats lay them out."""

import struct
import zlib


def _chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def png(width: int = 3, height: int = 2, *, padding: int = 0) -> bytes:
    """A PNG `width` × `height`; `padding` bytes in a private chunk make it as big as a test needs."""
    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    rows = b"".join(b"\x00" + b"\x10\x20\x30\xff" * width for _ in range(height))
    private = _chunk(b"prVt", b"\x00" * padding) if padding else b""
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", header)
        + private
        + _chunk(b"IDAT", zlib.compress(rows))
        + _chunk(b"IEND", b"")
    )


def jpeg(width: int = 4, height: int = 3, sof: int = 0xC0) -> bytes:
    frame = struct.pack(">BHHB", 8, height, width, 1) + b"\x01\x11\x00"
    scan = struct.pack(">B", 1) + b"\x01\x00" + b"\x00\x3f\x00"
    return (
        b"\xff\xd8"
        + b"\xff\xe0" + struct.pack(">H", 16) + b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
        + bytes([0xFF, sof]) + struct.pack(">H", 2 + len(frame)) + frame
        + b"\xff\xda" + struct.pack(">H", 2 + len(scan)) + scan
        + b"\x12\x34\xff\x00\x56"  # entropy-coded data, with a stuffed 0xFF
        + b"\xff\xd9"
    )  # fmt: skip


def webp(kind: bytes = b"VP8 ", width: int = 5, height: int = 4, *, then: bytes | None = b"VP8L") -> bytes:
    """A WebP of the `kind` given; a `VP8X` one has a chunk of kind `then` after its header (None: nothing)."""
    if kind == b"VP8 ":
        body = b"\x00\x00\x00" + b"\x9d\x01\x2a" + struct.pack("<HH", width, height) + b"\x00" * 4
    elif kind == b"VP8L":
        bits = (width - 1) | ((height - 1) << 14)
        body = b"\x2f" + struct.pack("<I", bits) + b"\x00" * 3
    else:
        body = b"\x00\x00\x00\x00" + (width - 1).to_bytes(3, "little") + (height - 1).to_bytes(3, "little")
    chunk = kind + struct.pack("<I", len(body)) + body + (b"\x00" if len(body) % 2 else b"")
    if kind == b"VP8X" and then is not None:
        chunk += webp(then, 1, 1, then=None)[12:] if then in (b"VP8 ", b"VP8L") else then + b"\x00" * 4
    return b"RIFF" + struct.pack("<I", 4 + len(chunk)) + b"WEBP" + chunk
