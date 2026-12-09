"""Finding a colleague by exact email (M8 part B plan, decision 16): a member choosing a substitute gives the
colleague's address in the body (never in a URL, so never in an access log), and learns their id and name only when
they're an enabled member of the same organization; anything else is the same 404. Lookups are counted per user
(`OPEN_SCHEDULER_THROTTLE_LOOKUPS`)."""

from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import update

from open_scheduler.storage import Database
from open_scheduler_app.storage import UserRow, writing

from ..conftest import FakeClock, Secrets
from .conftest import make_world, problem
from .test_organization_admin import Acme, make_acme

LOOKUP = "/organization/member-lookup"


@pytest.fixture
def acme(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[Acme]:
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets, THROTTLE_LOOKUPS="5/1h") as world:
        yield make_acme(world)


def lookup(acme: Acme, email: str, user: UserRow | None = None) -> Any:
    return acme.call(user or acme.carol, "POST", LOOKUP, {"email": email})


def test_a_member_finds_a_colleague_by_exact_email(acme: Acme) -> None:
    answer = lookup(acme, "bob@x.example")
    assert answer.status_code == 200, answer.text
    assert answer.json() == {"id": str(acme.bob.id), "name": "Bob Acme"}


def test_case_and_spaces_in_the_email_dont_matter(acme: Acme) -> None:
    assert lookup(acme, "  BOB@X.Example ").json()["id"] == str(acme.bob.id)


def test_anyone_else_is_the_same_404(acme: Acme) -> None:
    world = acme.world
    stranger = world.user("dave@y.example", "Dave Elsewhere")
    world.organization("Globex", stranger)  # another organization's member
    with writing(world.database) as s:
        s.execute(update(UserRow).where(UserRow.id == acme.bob.id).values(disabled_at=world.clock.now()))
    for email in ("nobody@x.example", "dave@y.example", "bob@x.example", "bob@x"):
        problem(lookup(acme, email), 404, "member.not_found")


def test_it_takes_a_post_from_a_member_only(acme: Acme) -> None:
    world = acme.world
    session = acme.session(acme.carol)
    got = world.call("GET", f"/api/app/v1{LOOKUP}?email=bob@x.example", None, session=session, organization=acme.id)
    assert got.status_code == 405
    loner = world.user("erin@z.example", "Erin Alone")
    alone = world.call("POST", f"/api/app/v1{LOOKUP}", {"email": "bob@x.example"}, session=world.sign_in(loner))
    problem(alone, 403, "organization.required")


def test_lookups_are_counted_per_user(acme: Acme) -> None:
    for _ in range(5):
        problem(lookup(acme, "nobody@x.example"), 404, "member.not_found")
    problem(lookup(acme, "bob@x.example"), 429, "throttle.wait")
    assert lookup(acme, "bob@x.example", acme.alice).status_code == 200  # another user's count
    acme.world.clock.advance(timedelta(hours=1, seconds=1))  # the window passes
    assert lookup(acme, "bob@x.example").status_code == 200
