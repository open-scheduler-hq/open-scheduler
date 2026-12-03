"""A host whose rules the test sets: each action of `refuse` is refused when its predicate holds for the check."""

from collections.abc import Callable

from starlette.requests import Request

from open_scheduler.hooks import AuthCheck, User
from open_scheduler.permissions import decide


class Rules:
    """Refuses each action of `refuse` when its predicate holds for the check, allows the rest, and keeps every check
    it was asked."""

    def __init__(self) -> None:
        self.refuse: dict[str, Callable[[AuthCheck], bool]] = {}
        self.checks: list[AuthCheck] = []

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        self.checks.append(check)
        rule = self.refuse.get(check.action)
        return rule is None or not rule(check)


class Decided(Rules):
    """The user "setup" may do anything; everyone else gets what the ready-made model, `decide()`, answers from their
    role assignments."""

    def authorize(self, check: AuthCheck) -> bool:
        self.checks.append(check)
        return check.user.id == "setup" or decide(check)


def private_unless_involved(check: AuthCheck) -> bool:
    """`booking.view` as the ready-made model answers it for someone without `booking.view_private`."""
    return check.booking is not None and check.booking.private and not check.booking.involved


def always(check: AuthCheck) -> bool:
    return True
