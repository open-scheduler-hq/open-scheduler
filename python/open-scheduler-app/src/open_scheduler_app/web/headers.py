"""The response headers (M7 spec §5.6), on every answer, refusals included."""

from typing import Final

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

__all__ = ["CONTENT_SECURITY_POLICY", "SecurityHeaders"]

# Bryntum's time field (`<bry-time>`) puts one fixed `<style>` in its shadow root (Core/widget/TimeField.js, 8.0.2): the
# policy allows that text by its hash and no other inline style (js/app-web/test/csp-time-field.test.ts pins it).
_TIME_FIELD_STYLE: Final = "'sha256-9gFv7K11EhulO6cMT3slV1QM7pzIAh4EtMaoK/cPvtU='"
# It may insert that element empty and fill it after (in German it does): an empty style applies nothing.
_EMPTY_STYLE: Final = "'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='"
CONTENT_SECURITY_POLICY: Final = (
    f"default-src 'self'; script-src 'self'; style-src 'self' {_TIME_FIELD_STYLE} {_EMPTY_STYLE}; "
    "style-src-attr 'unsafe-inline'; "
    "font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; "
    "form-action 'self'"
)
PERMISSIONS_POLICY: Final = (
    "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()"
)
_HSTS: Final = "max-age=31536000"  # no includeSubDomains: the operator's other hosts aren't ours to decide


class SecurityHeaders:
    """Adds the content security policy and its companions to every answer, HSTS over https, and `Cache-Control:
    no-store` to the app's API answers (and to the library's that don't set their own).

    `Cross-Origin-Resource-Policy: same-origin` refuses only another site's no-cors loads (`<img>`, `<script>`
    without `crossorigin`): what other origins use goes through CORS, which it doesn't touch. Pictures are fetched
    by the client and shown from `blob:` (M8 spec §6.1), plugins' UI modules come by `import()`, and calendar feeds
    are read by calendar servers, not pages. A route that means to be embedded elsewhere sets its own."""

    def __init__(self, app: ASGIApp, *, https: bool) -> None:
        self.app = app
        self.https = https

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path: str = scope["path"]

        async def sending(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers.setdefault("Content-Security-Policy", CONTENT_SECURITY_POLICY)
                headers.setdefault("X-Content-Type-Options", "nosniff")
                headers.setdefault("Referrer-Policy", "same-origin")
                headers.setdefault("Permissions-Policy", PERMISSIONS_POLICY)
                headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
                headers.setdefault("Cross-Origin-Resource-Policy", "same-origin")
                headers.setdefault("X-Frame-Options", "DENY")  # frame-ancestors 'none', for browsers before CSP 2
                if self.https:
                    headers.setdefault("Strict-Transport-Security", _HSTS)
                if path.startswith("/api/app/"):
                    headers["Cache-Control"] = "no-store"
                elif path.startswith("/api/"):
                    headers.setdefault("Cache-Control", "no-store")
            await send(message)

        await self.app(scope, receive, sending)
