"""The engine's tests (M6 part B): the identity tests' key pairs, and the least environment the engine starts with."""

from pathlib import Path

import pytest

from ..identity.conftest import Keys, keys, pem

__all__ = ["Keys", "keys", "minimal", "pem"]

ISSUER = "https://login.example.com/realms/acme"
AUDIENCE = "open-scheduler"


@pytest.fixture
def minimal(keys: Keys, tmp_path: Path) -> dict[str, str]:
    """An issuer, an audience, a public key and a SQLite file: what the engine needs to start."""
    return {
        "OPEN_SCHEDULER_DATABASE_URL": f"sqlite:///{tmp_path / 'engine.db'}",
        "OPEN_SCHEDULER_JWT_ISSUER": ISSUER,
        "OPEN_SCHEDULER_JWT_AUDIENCE": AUDIENCE,
        "OPEN_SCHEDULER_JWT_PUBLIC_KEYS": pem(keys.rsa),
    }
