"""Every problem the app answers with has a text in the web app's English and German message files (spec §4.13;
part F plan, Task 4): the web app translates by code and never shows one."""

import json
from pathlib import Path

import pytest

from open_scheduler_app.errors import CODES

MESSAGES = Path(__file__).resolve().parents[3] / "js" / "app-web" / "src" / "i18n"


@pytest.mark.parametrize("language", ["en", "de"])
def test_every_code_has_a_text(language: str) -> None:
    texts = json.loads((MESSAGES / f"{language}.json").read_text(encoding="utf-8"))
    missing = sorted(code for code in CODES if not str(texts.get(code, "")).strip())
    assert missing == []
