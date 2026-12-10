"""The demo's pictures (M8 part E): kept next to its database, in `<database>.files`, and one PNG the seed draws for
Microscope 1, so the sample needs no image file of its own."""

import struct
import zlib
from pathlib import Path

from open_scheduler.files import LocalFiles

WIDTH, HEIGHT = 96, 64


def files_for(database: Path) -> LocalFiles:
    """The store of the demo whose SQLite file is `database`: `demo.db` keeps its pictures in `demo.db.files`."""
    return LocalFiles(database.resolve().with_name(f"{database.name}.files"))


def _chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)


def microscope_png() -> bytes:
    """A 96 × 64 PNG: a dark microscope's outline on a light blue ground, drawn row by row."""

    def pixel(x: int, y: int) -> tuple[int, int, int]:
        dark = (40, 52, 70)
        base = 54 <= y <= 58 and 22 <= x <= 74  # the foot
        pillar = 24 <= x <= 30 and 14 <= y <= 56  # the arm
        tube = 34 <= x <= 44 and 6 <= y <= 30  # the eyepiece and tube
        stage = 34 <= y <= 38 and 30 <= x <= 64  # the stage
        lens = 38 <= x <= 41 and 30 <= y <= 34  # the objective
        return dark if base or pillar or tube or stage or lens else (214, 232, 248)

    rows = b"".join(b"\x00" + bytes(c for x in range(WIDTH) for c in pixel(x, y)) for y in range(HEIGHT))
    header = struct.pack(">IIBBBBB", WIDTH, HEIGHT, 8, 2, 0, 0, 0)  # 8-bit RGB
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", header) + _chunk(b"IDAT", zlib.compress(rows)) + _chunk(b"IEND", b"")
