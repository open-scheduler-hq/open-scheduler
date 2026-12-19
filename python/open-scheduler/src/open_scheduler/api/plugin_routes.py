"""Plugins' routes (M4 spec §3), served under `/v1/plugins/<name>/` after the core's.

- `router()` makes a router whose routes are signed in like the core's: 401 without a user (or for one of the
  library's own ids), JSON bodies only, the problem format for errors. Handlers take `Session`.
- `public_router()` makes a router whose routes get no user and no tenant, and call no host hook: the plugin works out
  what is asked from the request itself. Handlers take `Public`, the scheduler.

At startup, `check_routes` walks both routers, nested ones included, so that a route made some other way can't be
served open by mistake.
"""

import logging
from collections.abc import Callable, Iterator
from typing import Annotated, cast, get_args

from fastapi import APIRouter, Depends, Request
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute, iter_route_contexts
from starlette.routing import BaseRoute, Mount, WebSocketRoute

from ..hooks import Credential, CredentialHook
from ..plugins.declarations import PluginError, PluginRoutes
from ..service import Scheduler
from .routing import SchedulerRoute, Session, hooks_of, problems, scheduler_of

__all__ = [
    "Public",
    "PublicRoute",
    "Session",
    "check_routes",
    "credential_of",
    "include_plugin",
    "public_router",
    "router",
]

_log = logging.getLogger("open_scheduler.api")


UI_MODULE_PATH = "/ui.js"
"""A plugin's path at which the core serves its UI module (M7 spec §3.1); no plugin route may take it."""


class PublicRoute(APIRoute):
    """A plugin's route without a user, a tenant or a host hook (M4 spec §3). Errors are still problems."""


def router() -> APIRouter:
    """A router for a plugin's signed-in routes (`PluginRoutes.router`)."""
    return APIRouter(route_class=SchedulerRoute)


def public_router() -> APIRouter:
    """A router for a plugin's public routes (`PluginRoutes.public`)."""
    return APIRouter(route_class=PublicRoute)


def _scheduler(request: Request) -> Scheduler:
    return scheduler_of(request)


Public = Annotated[Scheduler, Depends(_scheduler)]
"""The scheduler, for a public route's handler: `scheduler.system_read()` reads the plugin's system tables."""


def credential_of(request: Request) -> Credential | None:
    """What a signed-in route's request was signed in with (M9 spec §5.2), from the hooks' optional
    `request_credential`; None without it. A hook that fails, or answers something else, is the host's bug: logged,
    and taken as None, which a route reads as "not known"."""
    hooks = hooks_of(request)
    if not isinstance(hooks, CredentialHook):
        return None
    try:
        answer = cast(object, hooks.request_credential(request))  # what a host gives, which may be wrong
    except Exception:
        _log.exception("the host's request_credential() failed; the credential is taken as unknown")
        return None
    if not isinstance(answer, Credential):
        _log.error("the host's request_credential() answered %.100r, not a Credential; taken as unknown", answer)
        return None
    return answer


_SESSION = get_args(Session)[1].dependency  # what `Session` depends on: the signed-in route's user and tenant


def _takes_session(dependant: Dependant) -> bool:
    return any(found.call is _SESSION or _takes_session(found) for found in dependant.dependencies)


def _label(route: BaseRoute, path: str | None) -> str:
    methods = getattr(route, "methods", None) or ()
    return " ".join([*sorted(methods), path or getattr(route, "path", "?")])


def _routes(router: APIRouter) -> Iterator[tuple[BaseRoute, str, str | None]]:
    """Each route of the router, nested routers' included, with its label and its path in the router."""
    for context in iter_route_contexts(router.routes):
        route = context.original_route
        yield route, _label(route, context.path), context.path or getattr(route, "path", None)


def check_routes(name: str, routes: PluginRoutes) -> None:
    """Raise `PluginError`, naming the plugin and the route, for a route of `routes.router` that isn't signed in
    (`router()`), one of `routes.public` that isn't public (`public_router()`) or that takes `Session` (it has no user
    or tenant), a WebSocket route, a mount or a plain Starlette route, and an operation id outside the plugin's
    namespace (`<name>_…`), and a route at `/ui.js`, where the core serves the plugin's UI module (M7 spec §3.1)."""
    for which, found, kind, maker in (
        ("router", routes.router, SchedulerRoute, "router()"),
        ("public", routes.public, PublicRoute, "public_router()"),
    ):
        if found is None:
            continue
        if not isinstance(found, APIRouter):  # pyright: ignore[reportUnnecessaryIsInstance] - untyped plugins
            raise PluginError(f"plugin {name!r}: PluginRoutes.{which} must be a router made with {maker}")
        for route, label, path in _routes(found):
            if path == UI_MODULE_PATH:
                raise PluginError(
                    f"plugin {name!r}: {label} is where the core serves the plugin's UI module (ui_module()): choose "
                    "another path"
                )
            if isinstance(route, WebSocketRoute):  # FastAPI's too
                raise PluginError(f"plugin {name!r}: {label} is a WebSocket route, which plugins can't serve")
            if isinstance(route, Mount):
                raise PluginError(f"plugin {name!r}: {label} is a mount, which plugins can't serve")
            if not isinstance(route, kind):
                raise PluginError(
                    f"plugin {name!r}: the route {label} in PluginRoutes.{which} must come from a router made with "
                    f"{maker}, so that it's checked as plugins' routes are"
                )
            assert isinstance(route, APIRoute)
            if kind is PublicRoute and _takes_session(route.dependant):
                raise PluginError(
                    f"plugin {name!r}: the public route {label} takes Session, which needs a signed-in user: take "
                    f"Public, or serve the route from router()"
                )
            if route.operation_id is not None and not route.operation_id.startswith(f"{name}_"):
                raise PluginError(
                    f"plugin {name!r}: the route {label} has the operation id {route.operation_id!r}, which must "
                    f"start with {name}_"
                )


def include_plugin(v1: APIRouter, name: str, routes: PluginRoutes) -> None:
    """Serve a plugin's routers under `/plugins/<name>` of `v1`, tagged `plugin:<name>`, each operation id
    `<name>_<function>` unless the route names its own. The document gives their errors as problems, as the core's:
    401 (signed-in routes only), 403, 404 and 422; a route's own `responses` win."""
    signed_in = problems()
    public = {status: response for status, response in signed_in.items() if status != 401}
    for found, errors in ((routes.router, signed_in), (routes.public, public)):
        if found is not None:
            v1.include_router(
                found,
                prefix=f"/plugins/{name}",
                tags=[f"plugin:{name}"],
                responses=errors,
                generate_unique_id_function=lambda route: f"{name}_{route.name}",
                # A signed-in route's session serves the plugin, which `session.as_plugin()` acts as (M10 spec §3.3).
                dependencies=[Depends(_serving(name))] if found is routes.router else None,
            )


def _serving(name: str) -> Callable[[Request], None]:
    """A dependency that marks the request as served by the plugin `name`, before its session is made."""

    def mark(request: Request) -> None:
        request.state.open_scheduler_plugin = name

    return mark
