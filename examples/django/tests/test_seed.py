"""`uv run manage.py seed` (part C plan, decision 8): Alice (a superuser) and Bob, and a workspace of meeting rooms."""

from io import StringIO
from pathlib import Path

import pytest
from django.contrib.auth.models import User as DjangoUser
from django.core.management import CommandError, call_command
from open_scheduler.hooks import User
from open_scheduler.service import Scheduler

from scheduler_site.hooks import TENANT_ID


@pytest.fixture
def example_db(monkeypatch: pytest.MonkeyPatch, scheduler_url: str) -> str:
    monkeypatch.setenv("EXAMPLE_DB", scheduler_url.removeprefix("sqlite:///"))
    return scheduler_url


def seed(*args: str) -> str:
    out = StringIO()
    call_command("seed", *args, stdout=out)
    return out.getvalue()


def workspaces(url: str) -> list[str]:
    scheduler = Scheduler(url)
    try:
        with scheduler.session(tenant_id=TENANT_ID, user=User(id="alice")) as s:
            return [workspace.name for workspace in s.workspaces.list().items]
    finally:
        scheduler.db.engine.dispose()


def test_seed_makes_two_users_and_a_workspace_and_prints_the_passwords(
    example_db: str, django_user_model: type[DjangoUser]
) -> None:
    said = seed()
    alice = django_user_model.objects.get(username="alice")
    bob = django_user_model.objects.get(username="bob")
    assert (alice.is_superuser, alice.get_full_name()) == (True, "Alice Admin")
    assert (bob.is_superuser, bob.get_full_name()) == (False, "Bob Member")
    for user in (alice, bob):
        password = said.split(f"{user.username} with the password ")[1].split()[0]
        assert user.check_password(password)
    assert workspaces(example_db) == ["Meeting rooms"]
    assert 'made the workspace "Meeting rooms"' in said


def test_seed_twice_changes_nothing_and_says_so(example_db: str, django_user_model: type[DjangoUser]) -> None:
    seed("--password", "first-password")
    said = seed("--password", "second-password")
    assert "alice exists already: unchanged" in said
    assert "bob exists already: unchanged" in said
    assert "a workspace exists already: unchanged" in said
    assert django_user_model.objects.get(username="bob").check_password("first-password")
    assert workspaces(example_db) == ["Meeting rooms"]


def test_a_given_password_is_both_users_and_isn_t_printed(example_db: str, django_user_model: type[DjangoUser]) -> None:
    said = seed("--password", "try-it-out")
    assert "try-it-out" not in said
    assert all(user.check_password("try-it-out") for user in django_user_model.objects.all())


def test_before_open_scheduler_s_tables_are_made_seed_says_how(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, db: None
) -> None:
    monkeypatch.setenv("EXAMPLE_DB", str(tmp_path / "empty.db"))
    with pytest.raises(CommandError, match="open-scheduler db upgrade"):
        seed("--password", "try-it-out")
