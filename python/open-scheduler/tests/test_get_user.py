"""The host's optional `get_user` method (M4 spec §12.4): a calendar feed reads as its owner is now, so it follows the
owner's groups and stops when the host no longer knows them. Hosts without it are still hooks; the `ics` plugin then
leaves itself out."""

import logging
from typing import cast

import pytest
from starlette.requests import Request

from open_scheduler.hooks import AllowAll, AuthCheck, Hooks, User, UserLookup
from open_scheduler.service import Scheduler

BOB = User(id="bob", display_name="Bob", groups=("staff",))


class WithoutLookup:
    """The three hooks, and no `get_user`."""

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        return True


class WithLookup(WithoutLookup):
    """Knows the users in `answers`, by tenant and id, and records what it's asked."""

    def __init__(self, answers: dict[tuple[str, str], object] | None = None) -> None:
        self.answers: dict[tuple[str, str], object] = {("acme", "bob"): BOB} if answers is None else answers
        self.asked: list[tuple[str, str]] = []

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        self.asked.append((tenant_id, user_id))
        return cast(User | None, self.answers.get((tenant_id, user_id)))


def test_allow_all_takes_any_id_as_a_user() -> None:
    assert isinstance(AllowAll(), UserLookup)
    assert AllowAll().get_user("acme", "x") == User(id="x")


def test_hooks_without_get_user_are_still_hooks_and_know_nobody() -> None:
    hooks = WithoutLookup()
    assert isinstance(hooks, Hooks)
    assert not isinstance(hooks, UserLookup)
    scheduler = Scheduler("sqlite://", hooks, load_entry_points=False)
    assert scheduler.users_known is False
    with pytest.raises(RuntimeError, match="get_user"):
        scheduler.get_user("acme", "bob")


def test_hooks_with_get_user_answer_the_user_or_none() -> None:
    hooks = WithLookup()
    scheduler = Scheduler("sqlite://", hooks, load_entry_points=False)
    assert scheduler.users_known is True
    assert scheduler.get_user("acme", "bob") == BOB
    assert scheduler.get_user("acme", "nobody") is None
    assert scheduler.get_user("other", "bob") is None
    assert hooks.asked == [("acme", "bob"), ("acme", "nobody"), ("other", "bob")]


@pytest.mark.parametrize("user_id", ["open-scheduler", "plugin:x"])
def test_the_library_s_own_ids_are_nobody_and_the_host_isnt_asked(user_id: str) -> None:
    hooks = WithLookup({("acme", user_id): User(id=user_id)})
    scheduler = Scheduler("sqlite://", hooks, load_entry_points=False)
    assert scheduler.get_user("acme", user_id) is None
    assert hooks.asked == []


@pytest.mark.parametrize("answer", [User(id="eve"), "bob"], ids=["another user", "not a user"])
def test_an_answer_that_isnt_the_user_asked_for_is_nobody_and_logged(
    answer: object, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.ERROR, logger="open_scheduler.service")
    scheduler = Scheduler("sqlite://", WithLookup({("acme", "bob"): answer}), load_entry_points=False)
    assert scheduler.get_user("acme", "bob") is None
    assert "get_user" in caplog.text
    assert "'bob'" in caplog.text


def test_without_hooks_any_id_is_a_user_as_with_allow_all() -> None:
    scheduler = Scheduler("sqlite://", load_entry_points=False)
    assert scheduler.users_known is True
    assert scheduler.get_user("acme", "x") == User(id="x")
    assert scheduler.get_user("acme", "plugin:x") is None
