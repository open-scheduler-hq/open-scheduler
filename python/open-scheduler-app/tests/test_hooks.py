"""`AppHooks` (M7 spec §4.7): the library's hooks, answered from the caller `Identify` found
and from the app's tables, one organization at a time."""

import uuid
from collections.abc import Generator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import event
from starlette.requests import Request

from open_scheduler.hooks import (
    AuthCheck,
    Challenge,
    Credential,
    CredentialHook,
    CredentialsExpiry,
    Hooks,
    MemberEmailCheck,
    User,
    UserBatchLookup,
    UserDirectory,
    UserLookup,
    VerifiedMemberLookup,
)
from open_scheduler.storage import Database
from open_scheduler_app.hooks import INSTANCE_TENANT, AppHooks
from open_scheduler_app.organizations import add_member
from open_scheduler_app.storage import GroupMemberRow, GroupRow, UserRow, writing
from open_scheduler_app.web import Caller, remember_caller

from .conftest import FakeClock
from .helpers import make_organization, make_user


def request_for(caller: Caller, headers: dict[str, str] | None = None) -> Request:
    scope: dict[str, Any] = {
        "type": "http",
        "method": "GET",
        "path": "/api/v1/me",
        "query_string": b"",
        "headers": [(name.lower().encode(), value.encode()) for name, value in (headers or {}).items()],
    }
    remember_caller(scope, caller)
    return Request(scope)


@contextmanager
def statements(database: Database) -> Generator[list[str]]:
    found: list[str] = []

    def count(*args: Any) -> None:
        found.append(str(args[2]))

    event.listen(database.engine, "before_cursor_execute", count)
    try:
        yield found
    finally:
        event.remove(database.engine, "before_cursor_execute", count)


def make_group(database: Database, organization_id: uuid.UUID, name: str, *members: uuid.UUID) -> uuid.UUID:
    with writing(database) as s:
        group = GroupRow(id=uuid.uuid4(), organization_id=organization_id, name=name, created_at=datetime.now(UTC))
        s.add(group)
        s.flush()
        for member in members:
            s.add(GroupMemberRow(group_id=group.id, user_id=member))
    return group.id


def test_the_hooks_are_every_protocol_the_app_answers(database: Database) -> None:
    hooks = AppHooks(database)
    for protocol in (Hooks, UserLookup, UserBatchLookup, UserDirectory, Challenge, CredentialsExpiry, CredentialHook):
        assert isinstance(hooks, protocol), protocol


def test_the_tenant_and_user_are_the_callers(database: Database, clock: FakeClock) -> None:
    hooks = AppHooks(database)
    alice = make_user(database, clock, "alice@x.example", "Alice")
    acme = make_organization(database, clock, "Acme", alice).id
    ends = clock.now() + timedelta(days=3)
    caller = Caller(
        user_id=alice.id,
        display_name="Alice",
        session_ends_at=ends,
        organization_id=acme,
        organization_ids=(acme,),
        groups=("g1",),
    )
    with statements(database) as found:
        assert hooks.get_tenant_id(request_for(caller)) == str(acme)
        assert hooks.get_current_user(request_for(caller)) == User(
            id=str(alice.id), display_name="Alice", groups=("g1",)
        )
        assert hooks.credentials_expire_at(request_for(caller)) == ends
    assert found == []  # all from the caller Identify read
    nobody = request_for(Caller())
    assert hooks.get_tenant_id(nobody) == INSTANCE_TENANT == "instance"
    assert hooks.get_current_user(nobody) is None
    assert hooks.credentials_expire_at(nobody) is None
    outside = request_for(Caller(user_id=alice.id, display_name="Alice"))  # signed in, in no organization
    assert hooks.get_tenant_id(outside) == "instance"
    assert hooks.get_current_user(outside) is None


def test_a_tokens_caller_is_its_user_in_its_organization(database: Database, clock: FakeClock) -> None:
    hooks = AppHooks(database)
    alice = make_user(database, clock, "alice@x.example", "Alice")
    acme = make_organization(database, clock, "Acme", alice).id
    ends = clock.now() + timedelta(days=30)
    caller = Caller(
        user_id=alice.id,
        display_name="Alice",
        token_id=uuid.uuid4(),
        read_only=True,
        token_ends_at=ends,
        organization_id=acme,
        organization_ids=(acme,),
        groups=("g1", "g2"),
        bearer=True,
    )
    request = request_for(caller, {"Authorization": "Bearer osat_x"})
    assert hooks.get_tenant_id(request) == str(acme)
    assert hooks.get_current_user(request) == User(id=str(alice.id), display_name="Alice", groups=("g1", "g2"))
    assert hooks.credentials_expire_at(request) == ends
    assert hooks.challenge(request) == "Bearer"
    endless = request_for(Caller(user_id=alice.id, token_id=uuid.uuid4(), organization_id=acme, bearer=True))
    assert hooks.credentials_expire_at(endless) is None


def test_the_challenge_follows_the_credentials_given(database: Database) -> None:
    hooks = AppHooks(database)
    assert hooks.challenge(request_for(Caller(), {"Authorization": "Bearer abc"})) == "Bearer"
    assert hooks.challenge(request_for(Caller())) is None


def test_the_credential_is_the_callers(database: Database) -> None:
    """A token's request is `bearer` with its read-only flag; a session's is `cookie`."""
    hooks = AppHooks(database)
    user = uuid.uuid4()
    token = Caller(user_id=user, token_id=uuid.uuid4(), read_only=True, bearer=True)
    assert hooks.request_credential(request_for(token)) == Credential("bearer", read_only=True)
    writer = Caller(user_id=user, token_id=uuid.uuid4(), bearer=True)
    assert hooks.request_credential(request_for(writer)) == Credential("bearer", read_only=False)
    session = Caller(user_id=user, session_id=uuid.uuid4())
    assert hooks.request_credential(request_for(session)) == Credential("cookie")
    assert hooks.request_credential(request_for(Caller())) == Credential("other")


def test_authorize_is_the_librarys_model(database: Database) -> None:
    hooks = AppHooks(database)
    viewer = frozenset({"workspace.view"})
    allowed = AuthCheck("t", User(id="u"), "workspace.view", None, workspace_id=uuid.uuid4(), permissions=viewer)
    refused = AuthCheck("t", User(id="u"), "tenant.admin", None, permissions=viewer)
    assert hooks.authorize(allowed) is True
    assert hooks.authorize(refused) is False


def test_get_user_answers_members_of_the_organization(database: Database, clock: FakeClock) -> None:
    hooks = AppHooks(database)
    alice = make_user(database, clock, "alice@x.example", "Alice")
    bob = make_user(database, clock, "bob@x.example", "Bob")
    acme = make_organization(database, clock, "Acme", alice).id
    globex = make_organization(database, clock, "Globex", bob).id
    with writing(database) as s:
        add_member(s, globex, alice.id, clock=clock)
    team = make_group(database, acme, "Team", alice.id)
    make_group(database, globex, "Elsewhere", alice.id)
    assert hooks.get_user(str(acme), str(alice.id)) == User(id=str(alice.id), display_name="Alice", groups=(str(team),))
    assert hooks.get_user(str(acme), str(bob.id)) is None  # not a member of Acme
    with writing(database) as s:
        stored = s.get(UserRow, alice.id)
        assert stored is not None
        stored.disabled_at = clock.now()
    assert hooks.get_user(str(acme), str(alice.id)) is None


def test_get_user_asks_nothing_for_what_cant_be_a_member(database: Database, clock: FakeClock) -> None:
    hooks = AppHooks(database)
    alice = make_user(database, clock, "alice@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    with statements(database) as found:
        assert hooks.get_user("instance", str(alice.id)) is None
        assert hooks.get_user(str(acme), "open-scheduler") is None
        assert hooks.get_user(str(acme), "plugin:ics") is None
        assert hooks.get_user("not-a-uuid", str(alice.id)) is None
        assert hooks.get_users("instance", [str(alice.id)]) == {}
        assert list(hooks.group_members("instance", str(uuid.uuid4()))) == []
        assert list(hooks.group_members(str(acme), "not-a-group")) == []
        assert list(hooks.all_users("instance")) == []
    assert found == []


def test_get_users_reads_a_batch_in_one_query(database: Database, clock: FakeClock) -> None:
    hooks = AppHooks(database)
    alice = make_user(database, clock, "alice@x.example", "Alice")
    acme = make_organization(database, clock, "Acme", alice).id
    people = [make_user(database, clock, f"p{n}@x.example", f"P{n}") for n in range(5)]
    with writing(database) as s:
        for person in people:
            add_member(s, acme, person.id, clock=clock)
    stranger = make_user(database, clock, "stranger@x.example")
    asked = [str(person.id) for person in people] + [str(stranger.id), "not-a-uuid", str(alice.id)]
    with statements(database) as found:
        answered = hooks.get_users(str(acme), asked)
    assert set(answered) == {str(person.id) for person in people} | {str(alice.id)}
    assert answered[str(people[2].id)].display_name == "P2"
    assert len([sql for sql in found if sql.lstrip().upper().startswith("SELECT")]) <= 2  # the users, their groups


def test_the_directory_lists_an_organizations_people(database: Database, clock: FakeClock) -> None:
    hooks = AppHooks(database)
    alice = make_user(database, clock, "alice@x.example")
    bob = make_user(database, clock, "bob@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    globex = make_organization(database, clock, "Globex", bob).id
    with writing(database) as s:
        add_member(s, acme, bob.id, clock=clock)
    team = make_group(database, acme, "Team", alice.id, bob.id)
    assert set(hooks.group_members(str(acme), str(team))) == {str(alice.id), str(bob.id)}
    assert list(hooks.group_members(str(globex), str(team))) == []  # Acme's group, asked in Globex
    assert set(hooks.all_users(str(acme))) == {str(alice.id), str(bob.id)}
    assert set(hooks.all_users(str(globex))) == {str(bob.id)}
    with writing(database) as s:
        stored = s.get(UserRow, bob.id)
        assert stored is not None
        stored.disabled_at = clock.now()
    assert set(hooks.all_users(str(acme))) == {str(alice.id)}
    assert set(hooks.group_members(str(acme), str(team))) == {str(alice.id)}


def test_a_verified_member_is_found_by_email(database: Database, clock: FakeClock) -> None:
    """People links a person to the member whose verified email is theirs (M10 spec §4.2), in any case."""
    hooks = AppHooks(database)
    alice = make_user(database, clock, "alice@x.example", "Alice")
    acme = make_organization(database, clock, "Acme", alice).id
    other = make_organization(database, clock, "Other", make_user(database, clock, "olga@x.example")).id
    unverified = make_user(database, clock, "uma@x.example", verified=False)
    disabled = make_user(database, clock, "dan@x.example")
    elsewhere = make_user(database, clock, "eve@x.example")
    with writing(database) as s:
        add_member(s, acme, unverified.id, clock=clock)
        add_member(s, acme, disabled.id, clock=clock)
        add_member(s, other, elsewhere.id, clock=clock)
        found = s.get(UserRow, disabled.id)
        assert found is not None
        found.disabled_at = clock.now()
    assert hooks.verified_member_by_email(str(acme), "Alice@X.example") == str(alice.id)
    assert hooks.verified_member_by_email(str(acme), " alice@x.example ") == str(alice.id)
    assert hooks.verified_member_by_email(str(acme), "uma@x.example") is None
    assert hooks.verified_member_by_email(str(acme), "dan@x.example") is None
    assert hooks.verified_member_by_email(str(acme), "eve@x.example") is None
    assert hooks.verified_member_by_email(str(other), "eve@x.example") == str(elsewhere.id)
    assert hooks.verified_member_by_email(INSTANCE_TENANT, "alice@x.example") is None
    assert hooks.verified_member_by_email(str(acme), "not an email") is None
    assert isinstance(hooks, VerifiedMemberLookup)
    # Verified or not, but of a member of this organization whose account is enabled.
    assert hooks.member_has_email(str(acme), str(unverified.id), "Uma@x.example") is True
    assert hooks.member_has_email(str(acme), str(alice.id), "alice@x.example") is True
    assert hooks.member_has_email(str(acme), str(alice.id), "uma@x.example") is False
    assert hooks.member_has_email(str(acme), str(disabled.id), "dan@x.example") is False
    assert hooks.member_has_email(str(acme), str(elsewhere.id), "eve@x.example") is False
    assert isinstance(hooks, MemberEmailCheck)


def test_a_member_is_found_only_at_the_very_domain(database: Database, clock: FakeClock) -> None:
    """Emails' keys casefold, so `straße.example` and `strasse.example` share one; they're two domains (IDNA 2008),
    so a person at one is never linked to the account at the other. Case alone still finds the member."""
    hooks = AppHooks(database)
    anna = make_user(database, clock, "Anna@Example.com", "Anna")
    acme = make_organization(database, clock, "Acme", anna).id
    xaver = make_user(database, clock, "x@straße.example", "Xaver")
    with writing(database) as s:
        add_member(s, acme, xaver.id, clock=clock)
    assert hooks.verified_member_by_email(str(acme), "anna@example.com") == str(anna.id)
    assert hooks.verified_member_by_email(str(acme), "x@STRAßE.example") == str(xaver.id)
    assert hooks.verified_member_by_email(str(acme), "x@xn--strae-oqa.example") is None  # another key: not matched
    assert hooks.verified_member_by_email(str(acme), "x@strasse.example") is None
