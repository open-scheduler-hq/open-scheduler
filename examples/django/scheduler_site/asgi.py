"""The ASGI application: `uv run serve` serves it, as would `uvicorn scheduler_site.asgi:application`."""

from scheduler_site.site import build_site

application = build_site()
