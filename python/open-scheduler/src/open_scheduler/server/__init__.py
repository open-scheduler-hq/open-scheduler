"""The engine (M6 spec §3) and its building blocks (M7 spec §3.4), for an app that builds its own server on the
library: a body limit, a public URL, strict CORS, `/readyz`'s probe, GET-only routes, the worker's lifespan, and the
database at start, with migration histories of the host's own. None of it needs uvicorn; `serve` does."""

from .blocks import (
    CORS_EXPOSED,
    CORS_HEADERS,
    CORS_METHODS,
    BodyLimit,
    BodyOverride,
    CompressedReads,
    GetOnlyRoute,
    PublicUrl,
    ReadinessProbe,
    StrictCors,
    cors_middleware,
    files_limit,
    plugin_limits,
    worker_lifespan,
)
from .database import (
    MIGRATION_LOCK,
    DatabaseNotReady,
    Histories,
    MigrationHistory,
    database_problems,
    prepare_database,
    readiness,
)
from .settings import EngineSettings, SettingsError, SettingsRead, masked_url, origin_of, read_settings

__all__ = [
    "CORS_EXPOSED",
    "CORS_HEADERS",
    "CORS_METHODS",
    "MIGRATION_LOCK",
    "BodyLimit",
    "BodyOverride",
    "CompressedReads",
    "DatabaseNotReady",
    "EngineSettings",
    "GetOnlyRoute",
    "Histories",
    "MigrationHistory",
    "PublicUrl",
    "ReadinessProbe",
    "SettingsError",
    "SettingsRead",
    "StrictCors",
    "cors_middleware",
    "database_problems",
    "files_limit",
    "masked_url",
    "origin_of",
    "plugin_limits",
    "prepare_database",
    "read_settings",
    "readiness",
    "worker_lifespan",
]
