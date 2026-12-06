"""pytest-django runs Django's tables in a test database of their own: an SQLite file, so that the API's threads see
what a test writes (M6 part C plan, decision 7)."""

from pathlib import Path

import pytest
from django.conf import settings


@pytest.fixture(scope="session")
def django_db_modify_db_settings(tmp_path_factory: pytest.TempPathFactory) -> None:
    folder: Path = tmp_path_factory.mktemp("django")
    settings.DATABASES["default"]["TEST"] = {"NAME": str(folder / "test.sqlite3")}
