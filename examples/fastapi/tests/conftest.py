from collections.abc import Iterator
from datetime import UTC, date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from open_scheduler.hooks import User
from open_scheduler.service import Scheduler
from open_scheduler.storage import migrate
from sqlalchemy import create_engine

READER = User(id="reader", display_name="Reader")
BERLIN = ZoneInfo("Europe/Berlin")


def berlin(day: date, hour: int = 0) -> datetime:
    """`hour` o'clock on `day` in Berlin, the sample's time zone, in UTC."""
    return datetime(day.year, day.month, day.day, hour, tzinfo=BERLIN).astimezone(UTC)


@pytest.fixture
def database_url(tmp_path: Path) -> str:
    url = f"sqlite:///{tmp_path / 'demo.db'}"
    engine = create_engine(url)
    migrate(engine)
    engine.dispose()
    return url


@pytest.fixture
def scheduler(database_url: str) -> Iterator[Scheduler]:
    scheduler = Scheduler(database_url, load_entry_points=False)
    yield scheduler
    scheduler.db.engine.dispose()


@pytest.fixture
def elements_dir(tmp_path: Path) -> Path:
    """A stand-in for js/elements/dist/standalone."""
    folder = tmp_path / "elements"
    folder.mkdir()
    (folder / "os-elements.js").write_text("customElements.define('os-timeline', class extends HTMLElement {});\n")
    return folder
