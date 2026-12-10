"""`just ai-smoke setup` (M9 spec §8; part B plan, decision 18): the two setup descriptions, run against the provider
the environment names, each answer printed with its summary, preview facts and the checks' outcome beside what a
good answer holds. For a person to read; never in CI, so here only with a fake provider."""

import io
import json
from pathlib import Path
from typing import Any

from open_scheduler_ai.providers import ProviderSettings
from open_scheduler_ai.smoke import SETUP_CASES, main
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
    code, _, err = run(["bookings"], ENVIRON)
    assert code == 2 and "setup" in err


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
