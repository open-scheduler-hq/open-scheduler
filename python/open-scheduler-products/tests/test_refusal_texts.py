"""Every refusal of the plugin's own has a text in each language: without one, a person reads the server's English
detail."""

import importlib
import pkgutil

import open_scheduler_products
from open_scheduler.errors import SchedulerError
from open_scheduler_products.texts import MESSAGES


def _refusals() -> set[str]:
    for module in pkgutil.walk_packages(open_scheduler_products.__path__, "open_scheduler_products."):
        importlib.import_module(module.name)
    found: set[str] = set()
    waiting = [SchedulerError]
    while waiting:
        kind = waiting.pop()
        waiting.extend(kind.__subclasses__())
        if kind.__module__.startswith("open_scheduler_products."):
            found.add(kind.default_code)
    return found


def test_every_refusal_has_a_text_in_each_language() -> None:
    codes = _refusals()
    assert "products.leave_last_counted_type" in codes
    for language in ("en", "de"):
        assert codes - MESSAGES[language].keys() == set(), language
