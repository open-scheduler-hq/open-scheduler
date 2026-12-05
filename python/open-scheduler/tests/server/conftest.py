"""The engine's tests (M6 part B): the identity tests' key pairs, the least environment the engine starts with, tokens
for it, and an engine built from an environment and migrated."""

import time
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import jwt
import pytest
from starlette.applications import Starlette

from open_scheduler.identity import KeyRing
from open_scheduler.server.app import create_server, server_state
from open_scheduler.server.database import prepare_database
from open_scheduler.server.settings import EngineSettings, read_settings

from ..identity.conftest import Keys, PrivateKey, keys, pem

__all__ = ["AUDIENCE", "ISSUER", "Keys", "P", "bearer", "engine", "keys", "minimal", "pem", "settings_of", "token"]

ISSUER = "https://login.example.com/realms/acme"
AUDIENCE = "open-scheduler"
P = "OPEN_SCHEDULER_"


@pytest.fixture
def minimal(keys: Keys, tmp_path: Path) -> dict[str, str]:
    """An issuer, an audience, a public key and a SQLite file: what the engine needs to start."""
    return {
        "OPEN_SCHEDULER_DATABASE_URL": f"sqlite:///{tmp_path / 'engine.db'}",
        "OPEN_SCHEDULER_JWT_ISSUER": ISSUER,
        "OPEN_SCHEDULER_JWT_AUDIENCE": AUDIENCE,
        "OPEN_SCHEDULER_JWT_PUBLIC_KEYS": pem(keys.rsa),
    }


def settings_of(environ: dict[str, str], *, own_keys: bool = False, **given: str | None) -> EngineSettings:
    """The settings of `environ` with `given` (names without the prefix; None removes one)."""
    found = dict(environ)
    for name, value in given.items():
        if value is None:
            found.pop(P + name, None)
        else:
            found[P + name] = value
    return read_settings(found, own_keys=own_keys).settings


def engine(
    environ: dict[str, str],
    *,
    hooks: Any = None,
    keys: KeyRing | None = None,
    plugins: Sequence[object] = (),
    migrate: bool = True,
    own_keys: bool = False,
    **given: str | None,
) -> Starlette:
    """The engine of `environ` with `given`, its database migrated (as `serve` does before it serves); jobs off unless
    `RUN_JOBS` is given."""
    given.setdefault("RUN_JOBS", "false")
    app = create_server(settings_of(environ, own_keys=own_keys, **given), hooks=hooks, keys=keys, plugins=plugins)
    if migrate:
        state = server_state(app)
        prepare_database(state.database, state.migrations, migrate=True)
    return app


def token(signer: PrivateKey | bytes, sub: str = "alice", *groups: str, alg: str = "RS256", **given: Any) -> str:
    now = int(time.time())
    claims: dict[str, Any] = {
        "iss": ISSUER,
        "aud": AUDIENCE,
        "sub": sub,
        "name": sub.title(),
        "groups": list(groups),
        "iat": now,
        "exp": now + 300,
        **given,
    }
    return jwt.encode(claims, signer, algorithm=alg)  # pyright: ignore[reportArgumentType]


def bearer(signer: PrivateKey | bytes, sub: str = "alice", *groups: str, alg: str = "RS256") -> dict[str, str]:
    return {"Authorization": f"Bearer {token(signer, sub, *groups, alg=alg)}"}
