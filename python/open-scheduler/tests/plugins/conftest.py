"""The tests of the plugin machinery load the plugins they make, without the built-in ones (M4 spec §2.1), which the
API tests and `tests/data_out` cover; a test that wants a built-in plugin sets `BUILTIN_PLUGINS` itself."""

from collections.abc import Iterator

import pytest

import open_scheduler.plugins.builtin as builtin


@pytest.fixture(autouse=True)
def no_built_in_plugins(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(builtin, "BUILTIN_PLUGINS", ())
    yield
