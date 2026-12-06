"""Open Scheduler's ASGI API under WSGI (part C plan, decision 1): a2wsgi's `ASGIMiddleware`, and one thing it lacks.

When a browser goes away, the WSGI server closes the response (waitress does at its next write: a live stream's next
ping, within 15 seconds). a2wsgi 1.10 then leaves the app's task waiting to send, so a live stream never ends: it
stays in Open Scheduler's hub, and its task waits, for good. `mount_asgi` cancels the task when the server closes a
response before its end, or drops it unread; a response that ended is left alone, so work the app does after it
(background tasks) runs.
"""

import asyncio
import contextlib
from collections.abc import Callable, Iterable, Iterator
from typing import TYPE_CHECKING, Final, cast

from a2wsgi import ASGIMiddleware
from a2wsgi.asgi_typing import ASGIApp as A2wsgiASGIApp
from a2wsgi.wsgi_typing import Environ, StartResponse
from starlette.types import ASGIApp, Receive, Scope, Send

if TYPE_CHECKING:
    from _typeshed.wsgi import WSGIApplication

__all__ = ["mount_asgi"]

_CANCEL: Final = "open_scheduler_example.cancel"  # where the ASGI side leaves its cancel, in the WSGI environ


def mount_asgi(app: ASGIApp) -> "WSGIApplication":
    """`app` as a WSGI app, for werkzeug's `DispatcherMiddleware` or any WSGI server."""
    return cast("WSGIApplication", _Mount(cast(A2wsgiASGIApp, _Cancellable(app))))


class _Cancellable:
    """The ASGI side: leaves a callback in the WSGI environ that cancels this request's task."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        environ = scope.get("wsgi_environ")
        task = asyncio.current_task()
        if isinstance(environ, dict) and task is not None:
            loop = asyncio.get_running_loop()
            cast(dict[str, object], environ)[_CANCEL] = lambda: loop.call_soon_threadsafe(task.cancel)
        await self.app(scope, receive, send)


class _Mount(ASGIMiddleware):
    def __call__(self, environ: Environ, start_response: StartResponse) -> Iterable[bytes]:
        return _Response(super().__call__(environ, start_response), cast(dict[str, object], environ))


class _Response:
    """The WSGI side: the response, whose `close()` before its end cancels the request's task."""

    def __init__(self, body: Iterable[bytes], environ: dict[str, object]) -> None:
        self.body = body
        self.environ = environ
        self.ended = False

    def __iter__(self) -> Iterator[bytes]:
        try:
            yield from self.body
            self.ended = True
        finally:
            self._cancel_unless_ended()  # also when the iterator is dropped unread, without a close()

    def close(self) -> None:
        try:
            close = getattr(self.body, "close", None)
            if callable(close):
                close()
        finally:
            self._cancel_unless_ended()

    def _cancel_unless_ended(self) -> None:
        cancel = self.environ.pop(_CANCEL, None)
        if not self.ended and callable(cancel):
            with contextlib.suppress(RuntimeError):  # the loop has closed: nothing is left to cancel
                cast(Callable[[], object], cancel)()
