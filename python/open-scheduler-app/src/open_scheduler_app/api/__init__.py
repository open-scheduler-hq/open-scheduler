"""The app's own API (M7 spec §6), mounted at `/api/app`: a FastAPI app whose document is
`/api/app/v1/openapi.json`. Its problems have the library's shape, with codes from `errors.CODES`."""

import json
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from open_scheduler.api.problems import install_problem_handlers, problem_response

from .. import __version__
from ..errors import CODES, AppError
from ..state import STATE_KEY, AppState
from .routes_instance import instance_routes
from .routes_instance_ai import instance_ai_routes
from .routes_notifications import notification_routes
from .routes_oidc import oidc_routes
from .routes_organization import organization_routes
from .routes_products import product_routes
from .routes_public import public
from .routes_qr import qr_routes
from .routes_samples import sample_routes
from .routes_session import signed_in_routes

__all__ = ["create_app_api", "render_app_openapi"]


async def _app_error(request: Request, error: Exception) -> JSONResponse:
    """An `AppError` as a problem. A 422 about fields is `validation_failed` with the items, as the library answers
    every invalid body, so a client reads one shape."""
    assert isinstance(error, AppError)
    if error.status == 422 and error.errors:
        return problem_response(422, "validation_failed", CODES["validation_failed"], errors=error.errors)
    extra: dict[str, Any] = {"errors": error.errors} if error.errors else {}
    return problem_response(error.status, error.code, error.detail, error.params, headers=error.headers, **extra)


def create_app_api(state: AppState | None) -> FastAPI:
    """The app's API; `state` None only builds its document."""
    app = FastAPI(
        title="Open Scheduler app",
        version=__version__,
        summary="Accounts, sessions and organizations of the Open Scheduler app.",
        generate_unique_id_function=lambda route: route.name,
        openapi_url="/v1/openapi.json",
        docs_url=None,
        redoc_url=None,
    )
    if state is not None:
        setattr(app.state, STATE_KEY, state)
    install_problem_handlers(app)
    app.add_exception_handler(AppError, _app_error)
    app.include_router(public)
    app.include_router(signed_in_routes)
    app.include_router(organization_routes)
    app.include_router(qr_routes)
    app.include_router(instance_routes)
    app.include_router(instance_ai_routes)
    app.include_router(notification_routes)
    app.include_router(product_routes)
    app.include_router(sample_routes)
    app.include_router(oidc_routes)
    return app


def render_app_openapi() -> str:
    """`python/open-scheduler-app/openapi.json`, as `just gen-client` writes it."""
    return json.dumps(create_app_api(None).openapi(), indent=2, ensure_ascii=False) + "\n"
