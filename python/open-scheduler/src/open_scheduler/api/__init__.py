"""The REST API (spec §5). `create_app` builds an ASGI app to mount under any path."""

from .app import create_app

__all__ = ["create_app"]
