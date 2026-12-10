"""Provider errors as problems (plan Task 5): every text's parameters are filled, for admins and for everyone."""

import re

import pytest

from open_scheduler_ai.errors import problem_of
from open_scheduler_ai.messages import MESSAGES
from open_scheduler_ai.providers import CODES, ProviderError


@pytest.mark.parametrize("for_admin", [False, True])
@pytest.mark.parametrize("code", sorted(CODES))
def test_every_texts_parameters_are_in_the_problem(code: str, for_admin: bool) -> None:
    problem = problem_of(ProviderError(code, "pip install 'open-scheduler-ai[openai]'"), for_admin=for_admin)
    for language in ("en", "de"):
        wanted = set(re.findall(r"\{(\w+)", MESSAGES[language].get(code, "")))
        assert wanted <= set(problem.params), (language, code)


def test_the_missing_provider_names_its_pip_command() -> None:
    install = "pip install 'open-scheduler-ai[openai]'"
    problem = problem_of(ProviderError("ai.provider_missing", install), for_admin=False)
    assert problem.params["install"] == install
