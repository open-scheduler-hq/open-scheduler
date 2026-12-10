"""`just ai-smoke setup` (M9 spec §8; part B plan, decision 18): the two setup descriptions, run against the provider
the environment names, each answer printed with its summary, preview facts and the checks' outcome beside what a
good answer holds. For a person to read; never in CI, so here only with a fake provider."""

import io
import json
from pathlib import Path
from typing import Any

from open_scheduler_ai.booking.prompt import ANSWER_SCHEMA
from open_scheduler_ai.providers import Completion, ProviderSettings
from open_scheduler_ai.smoke import BOOKING_CASES, SETUP_CASES, main
from open_scheduler_ai.testing import FakeProvider

LAB: dict[str, Any] = json.loads(
    (Path(__file__).parents[2] / "open-scheduler" / "tests" / "templates" / "lab.json").read_text()
)
ENVIRON = {
    "OPEN_SCHEDULER_AI_PROVIDER": "anthropic",
    "OPEN_SCHEDULER_AI_API_KEY": "sk-ant-api03-smoke-test-key",
    "OPEN_SCHEDULER_AI_MODEL": "claude-test",
}


def run(argv: list[str], environ: dict[str, str], fake: FakeProvider | None = None) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    seen: list[ProviderSettings] = []

    def factory(settings: ProviderSettings) -> FakeProvider:
        seen.append(settings)
        assert fake is not None
        return fake

    code = main(argv, environ=environ, factory=factory, out=out, err=err)
    if seen:
        assert seen[0].model == "claude-test" and seen[0].key == ENVIRON["OPEN_SCHEDULER_AI_API_KEY"]
    return code, out.getvalue(), err.getvalue()


def test_without_a_provider_in_the_environment_it_says_so_in_one_sentence() -> None:
    code, out, err = run(["setup"], {})
    assert (code, out) == (2, "")
    assert err.count("\n") == 1 and "OPEN_SCHEDULER_AI_PROVIDER" in err


def test_an_unknown_case_list_is_a_usage_error() -> None:
    for argv in (["bookings"], [], ["setup", "nonsense"]):
        code, _, err = run(argv, ENVIRON)
        assert code == 2 and "setup|booking" in err, argv


def test_it_prints_each_case_beside_what_a_good_answer_holds() -> None:
    lab = {k: v for k, v in LAB.items() if k != "bookings"}
    good = {"template": lab, "summary": "A lab with three microscopes."}
    fake = FakeProvider(replies=[good, {"summary": "no template"}])
    code, out, err = run(["setup"], ENVIRON, fake)
    assert (code, err) == (0, "")
    assert len(SETUP_CASES) == 2 and len(fake.requests) == 1 + 3  # the second case: a turn and two repairs
    for case in SETUP_CASES:
        assert case.description in out and all(holds in out for holds in case.holds)
    assert "A lab with three microscopes." in out and "Microscope" in out
    assert "checks: passed" in out and "checks: failed" in out and "value.required" in out
    assert ENVIRON["OPEN_SCHEDULER_AI_API_KEY"] not in out


def booking_answer(request: Completion) -> dict[str, Any]:
    """The first type sent, for the person's own resource (left out) or the first resource, tomorrow."""
    text = request.messages[0].text
    facts = json.loads(text[: text.index("\n\n")])
    kind = facts["booking_types"][0]
    return {
        "booking_type": kind["id"],
        "resources": [],
        "start": facts["today"],
        "end": None,
        "start_half": None,
        "end_half": None,
        "repeat": None,
        "tentative": False,
        "description": None,
        "question": None if "room" not in text.rsplit("\n", 1)[-1] else "Which room?",
        "choices": [{"label": "Big room", "text": "the big room"}],
    }


def test_the_booking_texts_print_each_draft_or_question_and_its_check() -> None:
    lab = {k: v for k, v in LAB.items() if k != "bookings"}

    def reply(request: Completion) -> dict[str, Any]:
        if request.schema is ANSWER_SCHEMA:
            return booking_answer(request)
        return {"template": lab, "summary": "A lab."}

    fake = FakeProvider(replies=[reply])
    code, out, err = run(["setup", "booking"], ENVIRON, fake)
    assert (code, err) == (0, "")
    booking = [r for r in fake.requests if r.schema is ANSWER_SCHEMA]
    assert len(BOOKING_CASES) == 10 and len(booking) == 10
    for case in BOOKING_CASES:
        assert case.text in out and case.holds in out
    assert "draft: Vacation for Anna Schmidt" in out and "check: ok" in out
    assert "the model's question: Which room?" in out and "Big room → the big room" in out
