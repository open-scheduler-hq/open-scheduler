"""Migration 0026: webhook secrets in a column wide enough for sealed ones (M9 spec §2.5). The secrets kept stay as
they are, and a process with the host's key seals them (`webhooks.seal_kept_secrets`); a downgrade keeps them while
none is sealed, and refuses, changing nothing, when one is."""

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import JSON, Boolean, Column, String, inspect, select
from sqlalchemy.engine import Engine

from open_scheduler.secrets import SecretBox
from open_scheduler.service.webhooks import SECRET_COLUMN, seal_kept_secrets
from open_scheduler.storage import Database
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import Webhook

from .migration_helpers import old_table, to_revision

NOW = datetime(2026, 12, 1, tzinfo=UTC)
SECRET = "whsec_" + "A" * 43 + "="
HOOK = uuid.UUID(int=7)
WEBHOOKS = old_table(
    "os_webhook",
    Column("url", String(2048)),
    Column("events", JSON),
    Column("workspace_ids", JSON),
    Column("include_private", Boolean),
    Column("active", Boolean),
    Column("secret", String(64)),
)
ROW: dict[str, Any] = {
    "id": HOOK,
    "tenant_id": "acme",
    "url": "https://hooks.example.com/in",
    "events": ["*"],
    "workspace_ids": [],
    "include_private": False,
    "active": True,
    "secret": SECRET,
    "metadata": {},
    "created_at": NOW,
    "updated_at": NOW,
}


@pytest.fixture
def old_engine(empty_engine: Engine) -> Engine:
    """A webhook as 0025 keeps it: its secret as it was shown."""
    to_revision(empty_engine, "0025")
    with empty_engine.begin() as connection:
        connection.execute(WEBHOOKS.insert(), [ROW])
    return empty_engine


def kept(engine: Engine) -> str:
    with engine.connect() as connection:
        return connection.execute(select(WEBHOOKS.c.secret)).scalar_one()


def test_a_kept_secret_stays_and_is_sealed_by_a_process_with_the_key(old_engine: Engine) -> None:
    to_revision(old_engine, "head")
    assert schema_diff(old_engine) == []
    assert kept(old_engine) == SECRET
    box = SecretBox(b"k" * 32)
    assert seal_kept_secrets(Database(old_engine), box) == 1
    sealed = kept(old_engine)
    assert len(sealed) > 64 and box.open(sealed, where=SECRET_COLUMN, row_id=HOOK).decode() == SECRET
    with Database(old_engine).session("acme") as s:
        assert s.scalars(select(Webhook.secret)).one() == sealed


def test_a_downgrade_keeps_kept_secrets_and_refuses_while_one_is_sealed(old_engine: Engine) -> None:
    to_revision(old_engine, "head")
    seal_kept_secrets(Database(old_engine), SecretBox(b"k" * 32))
    sealed = kept(old_engine)
    with pytest.raises(RuntimeError, match="sealed"):
        to_revision(old_engine, "0025", down=True)
    assert kept(old_engine) == sealed
    with old_engine.begin() as connection:
        connection.execute(WEBHOOKS.update().values(secret=SECRET))
    to_revision(old_engine, "0025", down=True)
    assert kept(old_engine) == SECRET
    [secret] = [c for c in inspect(old_engine).get_columns("os_webhook") if c["name"] == "secret"]
    assert getattr(secret["type"], "length", None) == 64
    to_revision(old_engine, "head")
    assert schema_diff(old_engine) == []
