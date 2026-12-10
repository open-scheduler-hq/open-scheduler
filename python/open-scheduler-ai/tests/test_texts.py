"""Every code the plugin answers has its text in English and German (CLAUDE.md §4.13; the part A review, finding
11): read from the source, so a new code without a text fails here."""

import re
from pathlib import Path

from open_scheduler_ai import AiPlugin
from open_scheduler_ai.messages import MESSAGES

SOURCE = Path(__file__).resolve().parents[1] / "src" / "open_scheduler_ai"


def test_every_code_in_the_source_has_its_texts() -> None:
    found = {code for path in SOURCE.rglob("*.py") for code in re.findall(r'"(ai\.[a-z_]+)"', path.read_text())}
    kinds = {kind.name for kind in AiPlugin(environ={}).job_kinds()}  # names of jobs, not codes
    codes = found - kinds
    assert codes and kinds <= found, "no codes found"
    for language in ("en", "de"):
        assert sorted(codes - set(MESSAGES[language])) == [], language
