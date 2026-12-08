"""Where the app sends a browser (part E plan, Task 1): `next`, which must be a path of the app (spec §6.1), and the
landing pages a redirect names, always under `PUBLIC_URL`."""

import re
from typing import Final
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

__all__ = ["MAX_NEXT", "landing", "safe_next"]

MAX_NEXT: Final = 2000
# Control characters (C0, DEL, C1), spaces of every kind and the line and paragraph separators: browsers drop or
# change some of them (a tab inside `/\t/evil` vanishes, leaving `//evil`), so a path holding one isn't trusted.
_UNSAFE: Final = re.compile(r"[\x00-\x20\x7f-\xa0  -​    　﻿\\]")


def safe_next(value: str | None) -> str:
    """`value` when it's a path of the app: it starts with one `/` (not `//`), holds no backslash, no control or space
    character, and is at most `MAX_NEXT` characters; anything else, a URL with a scheme included, becomes `/`."""
    if not value or len(value) > MAX_NEXT or not value.startswith("/") or value.startswith("//"):
        return "/"
    if _UNSAFE.search(value):
        return "/"
    return value


def landing(public_url: str, path: str, **query: str) -> str:
    """`PUBLIC_URL` and `path` (checked by `safe_next`), with `query` merged into the path's query (a name already
    there is replaced), before its fragment."""
    checked = urlsplit(safe_next(path))
    pairs = [(name, value) for name, value in parse_qsl(checked.query, keep_blank_values=True) if name not in query]
    pairs.extend(query.items())
    tail = urlunsplit(("", "", checked.path, urlencode(pairs), checked.fragment))
    return public_url.rstrip("/") + tail
