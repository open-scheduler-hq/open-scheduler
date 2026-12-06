"""`uv run serve`: the site under uvicorn, on http://127.0.0.1:8000 by default (part C plan, decisions 2 and 3).

Over plain http, set `DJANGO_DEBUG=1`: Django's cookies are otherwise `Secure`, and a browser that keeps those only
over https fails the login. Behind a proxy, name the proxy's addresses with `--forwarded-allow-ips`: uvicorn then
takes the scheme and the client's address from `X-Forwarded-Proto` and `X-Forwarded-For`, for Django and for Open
Scheduler's URLs (the proxy passes the `Host` header on). `manage.py runserver` doesn't serve Open Scheduler's API: it
is Django's own server.
"""

import argparse
import contextlib
import socket
import sys
from collections.abc import Sequence
from typing import Final

import uvicorn

from scheduler_site.site import BUNDLE, ELEMENTS_DIR, SchedulerSite, build_site

__all__ = ["main", "make_server"]

GRACE_SECONDS: Final = 30  # how long open requests get to finish once the server stops


def make_server(
    site: SchedulerSite, *, host: str, port: int, forwarded_allow_ips: str = "127.0.0.1", root_path: str = ""
) -> uvicorn.Server:
    """A uvicorn server for `site` whose stop ends open live streams first: uvicorn waits for open connections before
    the lifespan's end, and a stream stays open for up to 15 minutes. `root_path`: the path a proxy serves the site
    under, when it strips it."""
    config = uvicorn.Config(
        site,
        host=host,
        port=port,
        proxy_headers=True,
        forwarded_allow_ips=forwarded_allow_ips,
        root_path=root_path,
        lifespan="on",
        timeout_graceful_shutdown=GRACE_SECONDS,
        server_header=False,
    )
    hub = site.scheduler.hub

    class Server(uvicorn.Server):
        async def shutdown(self, sockets: list[socket.socket] | None = None) -> None:
            hub.close()  # open streams end now, with `restart`
            await super().shutdown(sockets)

    return Server(config)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="serve", description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("--host", default="127.0.0.1", help="the address to listen on (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="the port (default: 8000)")
    parser.add_argument(
        "--forwarded-allow-ips",
        default="127.0.0.1",
        help="the proxies whose X-Forwarded-* headers to trust, comma-separated (default: 127.0.0.1)",
    )
    parser.add_argument(
        "--root-path", default="", help="the path a proxy serves the site under, when it strips it (default: none)"
    )
    args = parser.parse_args(argv)
    if not (ELEMENTS_DIR / BUNDLE).is_file():
        print(f"{ELEMENTS_DIR / BUNDLE} is missing: run `just build` in the repository first", file=sys.stderr)
        return 1
    server = make_server(
        build_site(),
        host=args.host,
        port=args.port,
        forwarded_allow_ips=args.forwarded_allow_ips,
        root_path=args.root_path,
    )
    # uvicorn stops gracefully, then raises Ctrl+C again for its caller, which `uvicorn.run` swallows too.
    with contextlib.suppress(KeyboardInterrupt):
        server.run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
