"""The ASGI application, which `uv run serve` serves. Plain `uvicorn scheduler_site.asgi:application` serves it too,
but at a stop it waits for open live streams (up to 15 minutes), where `serve` ends them first."""

from scheduler_site.site import build_site

application = build_site()
