"""Open Scheduler embedded in a Django project (M6 spec §5): Django signs people in, Open Scheduler's API answers under
`/scheduler/`, and one SQLite file holds both's tables."""

import os
from pathlib import Path

__all__ = ["EXAMPLE_DIR", "database_path", "database_url"]

EXAMPLE_DIR = Path(__file__).resolve().parent.parent


def database_path() -> Path:
    """The SQLite file of Django's tables and Open Scheduler's: `EXAMPLE_DB`, or `db.sqlite3` in the example's
    folder."""
    return Path(os.environ.get("EXAMPLE_DB") or EXAMPLE_DIR / "db.sqlite3")


def database_url() -> str:
    """The same file as Open Scheduler's database URL (SQLAlchemy's)."""
    return f"sqlite:///{database_path()}"
