"""API tokens (M7 spec §5.4; part D plan, decision 11): made with a name, in one of the user's organizations, read-only
or not, ending when asked or when the organization's `token_max_days` says; stored as a hash and a hint; found by
the hash; used at most once a minute; revoked one by one or all at once."""

import hashlib
import re
import threading
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import func, select

from open_scheduler.storage import Database
from open_scheduler_app.errors import AppError
from open_scheduler_app.org_settings import OrganizationSettings
from open_scheduler_app.storage import ApiTokenRow, reading, writing
from open_scheduler_app.tokens import (
    MAX_TOKENS,
    PREFIX,
    TOKEN_ROUTES,
    USED_EVERY,
    NewToken,
    create_token,
    find_token,
    revoke,
    revoke_all,
    token_used,
)

from .conftest import FakeClock, Secrets
from .helpers import make_organization, make_user

NO_CAP = OrganizationSettings()


def make(
    database: Database,
    clock: FakeClock,
    user_id: uuid.UUID,
    organization_id: uuid.UUID,
    *,
    name: str = "Integration",
    read_only: bool = False,
    ends_in: timedelta | None = None,
    settings: OrganizationSettings = NO_CAP,
) -> NewToken:
    with writing(database) as s:
        return create_token(
            s,
            user_id=user_id,
            organization_id=organization_id,
            name=name,
            read_only=read_only,
            ends_at=clock.now() + ends_in if ends_in is not None else None,
            settings=settings,
            clock=clock,
        )


def refused(error: pytest.ExceptionInfo[AppError], status: int, code: str) -> None:
    assert (error.value.status, error.value.code) == (status, code)


def test_a_token_is_shown_once_and_stored_as_its_hash(database: Database, clock: FakeClock, secrets: Secrets) -> None:
    alice = make_user(database, clock, "alice@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    made = make(database, clock, alice.id, acme, name="  CI  ", read_only=True)
    secrets.secret(made.token)
    assert re.fullmatch(r"osat_[A-Za-z0-9_-]{43}", made.token) and made.token.startswith(PREFIX)
    assert made.token not in repr(made) and made.token not in repr(made.row)
    with reading(database) as s:
        row = s.get(ApiTokenRow, made.row.id)
        assert row is not None
        assert row.token_hash == hashlib.sha256(made.token.encode()).hexdigest()
        assert row.hint == made.token[5:13]
        assert (row.name, row.read_only, row.ends_at, row.last_used_at) == ("CI", True, None, None)
        assert (row.user_id, row.organization_id, row.created_at) == (alice.id, acme, clock.now())
        assert made.token not in str([getattr(row, column.key) for column in ApiTokenRow.__table__.columns])
        found = find_token(s, made.token)
        assert found is not None and found.id == made.row.id


@pytest.mark.parametrize(
    "given",
    ["", "osat_", "osat_" + "a" * 42, "osat_" + "a" * 44, "eyJhbGciOiJIUzI1NiJ9.e30.x", "OSAT_" + "a" * 43, "é" * 48],
)
def test_finding_takes_only_a_tokens_shape(database: Database, given: str) -> None:
    with reading(database) as s:
        assert find_token(s, given) is None


def test_an_unknown_token_of_the_right_shape_is_none(database: Database) -> None:
    with reading(database) as s:
        assert find_token(s, PREFIX + "A" * 43) is None


def test_the_name_is_checked(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    for name in ("", "   ", "a\nb", "x" * 101):
        with pytest.raises(AppError) as error:
            make(database, clock, alice.id, acme, name=name)
        refused(error, 422, "name.invalid")


def test_the_organization_is_one_of_hers(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    bob = make_user(database, clock, "bob@x.example")
    globex = make_organization(database, clock, "Globex", bob).id
    with pytest.raises(AppError) as error:
        make(database, clock, alice.id, globex)
    refused(error, 403, "organization.not_member")
    with pytest.raises(AppError) as error:
        make(database, clock, alice.id, uuid.uuid4())
    refused(error, 403, "organization.not_member")


def test_an_end_is_in_the_future(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    for ends_in in (timedelta(0), -timedelta(seconds=1)):
        with pytest.raises(AppError) as error:
            make(database, clock, alice.id, acme, ends_in=ends_in)
        refused(error, 422, "token.ends_invalid")
        assert error.value.errors[0]["path"] == ["body", "ends_at"]
    assert make(database, clock, alice.id, acme, ends_in=timedelta(days=36500)).row.ends_at is not None


def test_the_organizations_cap_sets_and_limits_the_end(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    capped = OrganizationSettings(token_max_days=30)
    assert make(database, clock, alice.id, acme, settings=capped).row.ends_at == clock.now() + timedelta(days=30)
    inside = make(database, clock, alice.id, acme, ends_in=timedelta(days=29), settings=capped)
    assert inside.row.ends_at == clock.now() + timedelta(days=29)
    exactly = make(database, clock, alice.id, acme, ends_in=timedelta(days=30), settings=capped)
    assert exactly.row.ends_at == clock.now() + timedelta(days=30)
    with pytest.raises(AppError) as error:
        make(database, clock, alice.id, acme, ends_in=timedelta(days=30, seconds=1), settings=capped)
    refused(error, 422, "token.ends_invalid")
    assert error.value.errors[0]["params"] == {"max_days": 30}


def test_a_token_made_before_the_cap_keeps_its_end(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    before = make(database, clock, alice.id, acme)
    make(database, clock, alice.id, acme, settings=OrganizationSettings(token_max_days=1))
    with reading(database) as s:
        row = s.get(ApiTokenRow, before.row.id)
        assert row is not None and row.ends_at is None


def test_a_user_has_at_most_max_tokens(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    globex = make_organization(database, clock, "Globex", alice).id
    for number in range(MAX_TOKENS):
        make(database, clock, alice.id, acme if number % 2 else globex)
    with pytest.raises(AppError) as error:
        make(database, clock, alice.id, acme)
    refused(error, 409, "token.limit")
    assert error.value.params == {"max": MAX_TOKENS}
    bob = make_user(database, clock, "bob@x.example")
    make(database, clock, bob.id, make_organization(database, clock, "Initech", bob).id)  # her limit isn't his


def test_use_is_noted_at_most_once_a_minute(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    made = make(database, clock, alice.id, acme)

    def row() -> ApiTokenRow:
        with reading(database) as s:
            found = s.get(ApiTokenRow, made.row.id)
            assert found is not None
            return found

    assert token_used(database, row(), clock=clock) == 1
    assert row().last_used_at == clock.now()
    clock.advance(USED_EVERY - timedelta(seconds=1))
    assert token_used(database, row(), clock=clock) == 0
    clock.advance(timedelta(seconds=1))
    stale = row()
    answers: list[int] = []
    threads = [
        threading.Thread(target=lambda: answers.append(token_used(database, stale, clock=clock))) for _ in range(4)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(answers) == [0, 0, 0, 1]
    assert row().last_used_at == clock.now()


def test_revoking_one_is_hers_only(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    bob = make_user(database, clock, "bob@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    bobs = make(database, clock, bob.id, make_organization(database, clock, "Globex", bob).id)
    hers = make(database, clock, alice.id, acme)
    with writing(database) as s, pytest.raises(AppError) as error:
        revoke(s, alice.id, bobs.row.id)
    refused(error, 404, "token.not_found")
    with writing(database) as s:
        revoke(s, alice.id, hers.row.id)
    with reading(database) as s:
        assert s.get(ApiTokenRow, hers.row.id) is None and s.get(ApiTokenRow, bobs.row.id) is not None
    with writing(database) as s, pytest.raises(AppError) as error:
        revoke(s, alice.id, hers.row.id)
    refused(error, 404, "token.not_found")


def test_revoking_all_of_a_user_or_of_one_organization(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    bob = make_user(database, clock, "bob@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    globex = make_organization(database, clock, "Globex", alice).id
    for organization in (acme, acme, globex):
        make(database, clock, alice.id, organization)
    make(database, clock, bob.id, make_organization(database, clock, "Initech", bob).id)
    with writing(database) as s:
        assert revoke_all(s, alice.id, organization_id=acme) == 2
    with writing(database) as s:
        assert revoke_all(s, alice.id) == 1
    with reading(database) as s:
        assert s.scalar(select(func.count()).select_from(ApiTokenRow)) == 1


def test_the_routes_a_token_reaches_in_the_apps_api() -> None:
    assert frozenset({("GET", "/api/app/v1/me"), ("GET", "/api/app/v1/organization/people")}) == TOKEN_ROUTES
