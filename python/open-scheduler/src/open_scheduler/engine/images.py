"""Telling a picture by its bytes (M8 spec §6.1; part E plan decisions 6 and 7).

PNG, JPEG and WebP only, each by its signature, a header that parses and an end that is there; never by a name or a
`Content-Type`. Nothing is decoded or re-encoded: this answers what the bytes are and how big the picture says it is.
SVG is never a picture here, since it can carry script.
"""

import struct
import zlib
from dataclasses import dataclass

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


@dataclass(frozen=True, slots=True)
class ImageInfo:
    content_type: str
    width: int
    height: int


def sniff_image(data: bytes) -> ImageInfo | None:
    """The picture `data` is, or None when it's none of PNG, JPEG and WebP, or one cut short or malformed."""
    if data.startswith(PNG_SIGNATURE):
        return _png(data)
    if data.startswith(b"\xff\xd8\xff"):
        return _jpeg(data)
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return _webp(data)
    return None


def _png(data: bytes) -> ImageInfo | None:
    """Chunks from IHDR to IEND, each whole with its CRC; bytes after IEND don't matter (the file is served as PNG)."""
    at = len(PNG_SIGNATURE)
    size: tuple[int, int] | None = None
    seen_data = False
    while at + 12 <= len(data):
        (length,) = struct.unpack_from(">I", data, at)
        kind = data[at + 4 : at + 8]
        end = at + 12 + length
        if end > len(data):
            return None
        body = data[at + 8 : at + 8 + length]
        (crc,) = struct.unpack_from(">I", data, at + 8 + length)
        if zlib.crc32(kind + body) != crc:
            return None
        if size is None:
            if kind != b"IHDR" or length != 13:
                return None
            width, height = struct.unpack_from(">II", body)
            if width == 0 or height == 0:
                return None
            size = (width, height)
        elif kind == b"IDAT":
            seen_data = True
        elif kind == b"IEND":
            return ImageInfo("image/png", *size) if seen_data else None
        at = end
    return None


# Start-of-frame markers: C0–CF but DHT (C4), JPG (C8) and DAC (CC).
_FRAMES = frozenset(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC}
# Markers without a length: TEM and the restarts.
_STANDALONE = frozenset({0x01, *range(0xD0, 0xD8)})


def _jpeg(data: bytes) -> ImageInfo | None:
    """Segments walked from SOI; a frame header before the first scan; scans read through to EOI. Of several frame
    headers, the biggest picture counts, so a later small one can't hide a huge first one from the size cap."""
    at = 2
    size: tuple[int, int] | None = None
    while at < len(data):
        if data[at] != 0xFF:
            return None
        while at < len(data) and data[at] == 0xFF:  # fill bytes
            at += 1
        if at >= len(data):
            return None
        marker = data[at]
        at += 1
        if marker == 0xD9:  # EOI
            return ImageInfo("image/jpeg", *size) if size else None
        if marker in _STANDALONE:
            continue
        if at + 2 > len(data):
            return None
        (length,) = struct.unpack_from(">H", data, at)
        if length < 2 or at + length > len(data):
            return None
        if marker in _FRAMES:
            if length < 8:
                return None
            height, width = struct.unpack_from(">HH", data, at + 3)
            if width == 0 or height == 0:
                return None
            if size is None or width * height > size[0] * size[1]:
                size = (width, height)
        at += length
        if marker == 0xDA:  # SOS: entropy-coded data up to the next marker that isn't stuffing or a restart
            if size is None:
                return None
            at = _after_scan(data, at)
            if at < 0:
                return None
    return None


def _after_scan(data: bytes, at: int) -> int:
    """Where the marker after a scan's data starts, or -1 when the data runs out."""
    while True:
        at = data.find(b"\xff", at)
        if at < 0 or at + 1 >= len(data):
            return -1
        following = data[at + 1]
        if following == 0x00 or following == 0xFF or 0xD0 <= following <= 0xD7:
            at += 1 if following == 0xFF else 2
            continue
        return at


def _webp(data: bytes) -> ImageInfo | None:
    """The RIFF container whole (its size is the file's), and the first chunk's picture size; an extended one
    (`VP8X`) needs its picture after it."""
    if len(data) < 20 or struct.unpack_from("<I", data, 4)[0] != len(data) - 8:
        return None
    kind = data[12:16]
    (length,) = struct.unpack_from("<I", data, 16)
    if 20 + length > len(data):
        return None
    if kind == b"VP8 ":
        if length < 10 or data[23:26] != b"\x9d\x01\x2a":
            return None
        width, height = (value & 0x3FFF for value in struct.unpack_from("<HH", data, 26))
    elif kind == b"VP8L":
        if length < 5 or data[20] != 0x2F:
            return None
        (bits,) = struct.unpack_from("<I", data, 21)
        width, height = (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    elif kind == b"VP8X":
        if length < 10 or not _has_picture(data, 20 + length + length % 2):
            return None
        width = int.from_bytes(data[24:27], "little") + 1
        height = int.from_bytes(data[27:30], "little") + 1
    else:
        return None
    if width == 0 or height == 0:
        return None
    return ImageInfo("image/webp", width, height)


_PICTURES = frozenset({b"VP8 ", b"VP8L", b"ANMF"})  # a still picture's data, or an animation's frame


def _has_picture(data: bytes, at: int) -> bool:
    """Whether the chunks from `at` on, each whole, hold a picture's data."""
    while at + 8 <= len(data):
        kind = data[at : at + 4]
        (length,) = struct.unpack_from("<I", data, at + 4)
        if at + 8 + length > len(data):
            return False
        if kind in _PICTURES:
            return True
        at += 8 + length + length % 2
    return False
