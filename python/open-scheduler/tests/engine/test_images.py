"""Telling a picture by its bytes (M8 spec §6.1; part E plan decisions 6, 7): PNG, JPEG and WebP, nothing else."""

import struct

from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.engine.images import ImageInfo, sniff_image

from ..pictures import jpeg, png, webp


def test_a_png_with_its_size() -> None:
    assert sniff_image(png(3, 2)) == ImageInfo("image/png", 3, 2)


def test_a_png_cut_before_its_end_is_not_an_image() -> None:
    whole = png()
    assert sniff_image(whole[: whole.index(b"IEND") - 4]) is None
    assert sniff_image(whole[:8]) is None


def test_a_png_with_a_wrong_crc_is_not_an_image() -> None:
    whole = bytearray(png())
    whole[29] ^= 0xFF  # inside IHDR's CRC
    assert sniff_image(bytes(whole)) is None


def test_a_png_with_no_width_is_not_an_image() -> None:
    assert sniff_image(png(0, 2)) is None


def test_html_svg_heic_and_nothing_are_not_images() -> None:
    for data in (
        b"",
        b"<!doctype html><html><script>alert(1)</script></html>",
        b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        b'<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>',
        b"\xef\xbb\xbf<svg/>",
        b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic",
        b"GIF89a\x01\x00\x01\x00\x00\x00\x00;",
    ):
        assert sniff_image(data) is None, data[:20]


def test_baseline_and_progressive_jpegs() -> None:
    assert sniff_image(jpeg(4, 3, 0xC0)) == ImageInfo("image/jpeg", 4, 3)
    assert sniff_image(jpeg(640, 480, 0xC2)) == ImageInfo("image/jpeg", 640, 480)


def test_a_jpeg_without_its_end_or_its_frame_is_not_an_image() -> None:
    whole = jpeg()
    assert sniff_image(whole[:-2]) is None
    no_frame = whole.replace(whole[whole.index(b"\xff\xc0") : whole.index(b"\xff\xda")], b"")
    assert sniff_image(no_frame) is None


def test_webp_in_its_three_kinds() -> None:
    assert sniff_image(webp(b"VP8 ", 5, 4)) == ImageInfo("image/webp", 5, 4)
    assert sniff_image(webp(b"VP8L", 300, 200)) == ImageInfo("image/webp", 300, 200)
    assert sniff_image(webp(b"VP8X", 70_000, 9)) == ImageInfo("image/webp", 70_000, 9)


def test_a_jpeg_is_as_big_as_its_biggest_frame() -> None:
    """Deferred finding 348: a later frame header said less than the first, which browsers decode, so a huge picture
    passed the megapixel cap."""
    small = jpeg(4, 3)
    at = small.index(b"\xff\xc0")
    frame = small[at : small.index(b"\xff\xda")]
    huge = frame.replace(struct.pack(">HH", 3, 4), struct.pack(">HH", 20_000, 30_000))
    assert sniff_image(small[:at] + huge + small[at:]) == ImageInfo("image/jpeg", 30_000, 20_000)
    assert sniff_image(small[:at] + frame + huge + small[at + len(frame) :]) == ImageInfo("image/jpeg", 30_000, 20_000)


def test_an_extended_webp_needs_its_picture() -> None:
    """Deferred finding 348: a `VP8X` header with no picture after it is no image (an animation's frames are one)."""
    assert sniff_image(webp(b"VP8X", 70, 9, then=None)) is None
    assert sniff_image(webp(b"VP8X", 70, 9, then=b"EXIF")) is None
    for then in (b"VP8 ", b"VP8L", b"ANMF"):
        assert sniff_image(webp(b"VP8X", 70, 9, then=then)) == ImageInfo("image/webp", 70, 9), then


def test_a_webp_whose_riff_size_is_wrong_is_not_an_image() -> None:
    whole = webp()
    assert sniff_image(whole + b"<html>") is None
    assert sniff_image(whole[:-2]) is None


SIGNATURES = (b"\x89PNG", b"\xff\xd8", b"RIFF")


@settings(max_examples=300)
@given(st.binary(max_size=200))
def test_random_bytes_are_never_an_image(data: bytes) -> None:
    if not data.startswith(SIGNATURES):
        assert sniff_image(data) is None


@settings(max_examples=100)
@given(st.binary(max_size=200))
def test_a_png_with_anything_after_its_end_stays_a_png(tail: bytes) -> None:
    """A file that is two things at once is told as the picture it is (Review Focus 1); it's served as one."""
    assert sniff_image(png() + tail) == ImageInfo("image/png", 3, 2)
