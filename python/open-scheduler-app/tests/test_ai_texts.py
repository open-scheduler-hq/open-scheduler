"""The web app's copies of the AI plugin's problem texts (part A plan, Task 6): the instance's AI screen has no
organization, so the plugin's texts, which come with an organization's plugins, aren't loaded there; the app's message
files carry them, and must say what the plugin says."""

import json
from pathlib import Path

import pytest

from open_scheduler_ai.messages import MESSAGES

WEB = Path(__file__).resolve().parents[3] / "js" / "app-web" / "src" / "i18n"


@pytest.mark.parametrize("language", ["en", "de"])
def test_the_web_apps_ai_texts_are_the_plugins(language: str) -> None:
    web = json.loads((WEB / f"{language}.json").read_text(encoding="utf-8"))
    assert {code: web.get(code) for code in MESSAGES[language]} == MESSAGES[language]
