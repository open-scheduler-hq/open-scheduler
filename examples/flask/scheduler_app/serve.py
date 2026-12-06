"""`uv run serve` (part C plan, decisions 1 and 6): the example under waitress.

Each open timeline holds one of waitress's threads for its live stream (WSGI has no other way), so `--threads` is the
number of timelines open at once plus a few for the other requests (default 32). A stop (Ctrl+C or SIGTERM) first
ends the open streams with `restart`, so browsers reconnect to the next server and the threads are free at once.

Behind a proxy: `--trusted-proxy <its address>` makes waitress take its `X-Forwarded-Proto`, `-Host` and `-For`, so
the app and Open Scheduler see `https` and the public host (a calendar feed's URL is right). If the proxy serves the
site under a path, add `--url-prefix /that/path`. Over plain http, set `FLASK_DEBUG=1`: the session cookie is
otherwise `Secure`, and a browser that keeps such cookies only over https fails the login.
"""

import argparse
import logging
import signal
import sys
from collections.abc import Sequence
from types import FrameType
from typing import Any

from flask import Flask
from open_scheduler.api import scheduler_of
from open_scheduler.service.stream import Hub
from waitress.server import create_server
from waitress.task import ThreadedTaskDispatcher

from scheduler_app import BUNDLE, ELEMENTS_DIR, create_app

__all__ = ["main", "make_server"]

PROXY_HEADERS = frozenset({"x-forwarded-proto", "x-forwarded-host", "x-forwarded-for"})


class _StreamsEndFirst(ThreadedTaskDispatcher):
    """Waitress's threads, whose shutdown (at a stop) first ends the live streams: each stream's thread writes its
    `restart` and is free, where it would otherwise wait for the stream's next ping."""

    def __init__(self, hub: Hub) -> None:
        super().__init__()
        self.hub = hub

    def shutdown(self, cancel_pending: bool = True, timeout: int = 5) -> bool:
        self.hub.close()
        return super().shutdown(cancel_pending, timeout)


def make_server(
    app: Flask,
    *,
    host: str,
    port: int,
    threads: int,
    trusted_proxy: str | None = None,
    url_prefix: str = "",
) -> Any:
    """Waitress's server for `app`, not yet running: `.run()` serves until a stop."""
    dispatcher = _StreamsEndFirst(scheduler_of(app.extensions["open_scheduler"]).hub)
    dispatcher.set_thread_count(threads)
    options: dict[str, Any] = {
        "host": host,
        "port": port,
        "threads": threads,
        "ident": None,
        # Keep reading a connection while its request runs, so that a browser's close is seen at once and a live
        # stream ends at its next ping (within 15 s). Without it, only failed writes show it: two or three pings.
        "channel_request_lookahead": 1,
    }
    if trusted_proxy:
        options |= {
            "trusted_proxy": trusted_proxy,
            "trusted_proxy_headers": set(PROXY_HEADERS),
            "clear_untrusted_proxy_headers": True,
        }
    if url_prefix:
        options["url_prefix"] = url_prefix
    return create_server(app, _dispatcher=dispatcher, **options)  # `_dispatcher`: waitress's own way to pass one


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="serve", description="Serve the Flask example with waitress.")
    parser.add_argument("--host", default="127.0.0.1", help="the address to listen on (default 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="the port (default 8000)")
    parser.add_argument("--threads", type=int, default=32, help="open timelines at once, plus a few (default 32)")
    parser.add_argument("--trusted-proxy", metavar="ADDRESS", help="the proxy whose X-Forwarded-* headers to trust")
    parser.add_argument("--url-prefix", default="", metavar="PATH", help="the path the proxy serves the site under")
    args = parser.parse_args(argv)
    if not (ELEMENTS_DIR / BUNDLE).is_file():
        print(f"The elements' bundle isn't built ({ELEMENTS_DIR / BUNDLE}): run `just build` first.", file=sys.stderr)
        return 1
    app = create_app(elements_dir=ELEMENTS_DIR)
    server = make_server(
        app,
        host=args.host,
        port=args.port,
        threads=args.threads,
        trusted_proxy=args.trusted_proxy,
        url_prefix=args.url_prefix,
    )
    logging.basicConfig()
    logging.getLogger("waitress").setLevel(logging.INFO)  # its "Serving on", and the threads it runs short of
    server.print_listen("Serving on http://{}:{}")
    # Ctrl+C and SIGTERM (Docker, systemd) both stop it: waitress stops at a KeyboardInterrupt, which Python doesn't
    # raise when the process started with SIGINT ignored (a shell script's `serve &`).
    previous = {number: signal.signal(number, _interrupt) for number in (signal.SIGINT, signal.SIGTERM)}
    try:
        server.run()  # until a stop: then waitress shuts its threads down, our streams first
    finally:
        for number, handler in previous.items():
            signal.signal(number, handler)
    return 0


def _interrupt(signum: int, frame: FrameType | None) -> None:
    raise KeyboardInterrupt
