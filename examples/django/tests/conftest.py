"""pytest-django runs Django's tables in a test database of their own: an SQLite file, so that the API's threads see
what a test writes (M6 part C plan, decision 7). Open Scheduler's tables are in a fresh file per test."""

from collections.abc import Iterator
from pathlib import Path

import pytest
from django.conf import settings
from django.contrib.auth.models import User as DjangoUser
from open_scheduler.storage import migrate
from sqlalchemy import create_engine
from starlette.testclient import TestClient

from scheduler_site.site import SchedulerSite, build_site
from tests.support import ORIGIN


@pytest.fixture(scope="session")
def django_db_modify_db_settings(tmp_path_factory: pytest.TempPathFactory) -> None:
    folder: Path = tmp_path_factory.mktemp("django")
    settings.DATABASES["default"].setdefault("TEST", {})["NAME"] = str(folder / "test.sqlite3")  # in place: Django's
    # own TEST settings are in the same dict


@pytest.fixture
def scheduler_url(tmp_path: Path) -> str:
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    engine = create_engine(url)
    migrate(engine)  # `uv run open-scheduler db upgrade` in the README
    engine.dispose()
    return url


@pytest.fixture
def elements_dir(tmp_path: Path) -> Path:
    """The elements' bundle, as `just build` makes it; CI's job for the examples builds no JS."""
    folder = tmp_path / "elements"
    folder.mkdir()
    (folder / "os-elements.js").write_text("// the elements' bundle\n")
    return folder


@pytest.fixture
def site(scheduler_url: str, elements_dir: Path, transactional_db: None) -> Iterator[SchedulerSite]:
    """`transactional_db`: the API reads Django's users in threads of its own, which see only what is committed."""
    site = build_site(scheduler_url, elements_dir=elements_dir, run_jobs=False)
    yield site
    site.scheduler.db.engine.dispose()


@pytest.fixture
def client(site: SchedulerSite) -> Iterator[TestClient]:
    with TestClient(site, base_url=ORIGIN) as client:  # `with`: the site's lifespan runs
        yield client


@pytest.fixture
def alice(django_user_model: type[DjangoUser], transactional_db: None) -> DjangoUser:
    return django_user_model.objects.create_superuser(
        "alice", None, "alice-password", first_name="Alice", last_name="Admin"
    )


@pytest.fixture
def bob(django_user_model: type[DjangoUser], transactional_db: None) -> DjangoUser:
    return django_user_model.objects.create_user("bob", password="bob-password", first_name="Bob", last_name="Member")
