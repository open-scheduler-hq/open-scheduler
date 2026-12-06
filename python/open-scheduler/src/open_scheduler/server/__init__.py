"""The engine (M6 spec §3) and its building blocks (M7 spec §3.7), for an app that builds its own server on the
library: a body limit, a public URL, strict CORS, `/readyz`'s probe, GET-only routes, the worker's lifespan, and the
database at start, with migration histories of the host's own. None of it needs uvicorn; `serve` does."""

from .blocks import (
    CORS_EXPOSED,
    CORS_HEADERS,
    CORS_METHODS,
    BodyLimit,
    GetOnlyRoute,
    PublicUrl,
    ReadinessProbe,
    StrictCors,
    cors_middleware,
    worker_lifespan,
)
from .database import MIGRATION_LOCK, DatabaseNotReady, Histories, MigrationHistory, prepare_database, readiness

__all__ = [
    "CORS_EXPOSED",
    "CORS_HEADERS",
    "CORS_METHODS",
    "MIGRATION_LOCK",
    "BodyLimit",
    "DatabaseNotReady",
    "GetOnlyRoute",
    "Histories",
    "MigrationHistory",
    "PublicUrl",
    "ReadinessProbe",
    "StrictCors",
    "cors_middleware",
    "prepare_database",
    "readiness",
    "worker_lifespan",
]
