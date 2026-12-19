"""Helpers for the targeted-write tests (M10 spec §3.1): a host that records each check and answers with a policy."""

from collections.abc import Callable

from starlette.requests import Request

from open_scheduler.hooks import TARGETED_WRITES, AuthCheck, User, Write
from open_scheduler.permissions import decide


class Recording:
    """A host that records each check and answers it with `answer` (by default `decide()`)."""

    def __init__(self, answer: Callable[[AuthCheck], bool] = decide) -> None:
        self.answer = answer
        self.checks: list[AuthCheck] = []

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        self.checks.append(check)
        return self.answer(check)


def targeted(host: Recording) -> list[tuple[str, Write]]:
    """The targeted writes asked since the host's checks were last cleared, with their targets."""
    found: list[tuple[str, Write]] = []
    for check in host.checks:
        if check.action in TARGETED_WRITES:
            assert isinstance(check.target, Write), check
            found.append((check.action, check.target))
    return found


def old_actions(host: Recording) -> list[str]:
    """The admin checks asked since the host's checks were last cleared."""
    return [c.action for c in host.checks if c.action in ("tenant.admin", "workspace.admin")]
