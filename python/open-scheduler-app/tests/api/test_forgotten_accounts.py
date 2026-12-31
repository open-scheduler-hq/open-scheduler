"""An account or a membership goes in the app's write, and the library forgets the person after it. What it couldn't
forget then is done again by housekeeping until it has worked, and never takes what they were given since."""

import logging
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.exc import OperationalError

from open_scheduler.errors import LastAdmin
from open_scheduler.hooks import User
from open_scheduler.schemas import Principal, RoleAssignmentIn, RoleIn
from open_scheduler.storage.models import RoleAssignment
from open_scheduler_app import invitations
from open_scheduler_app.admins import admin_principals
from open_scheduler_app.housekeeping import housekeeping
from open_scheduler_app.invitations import forget_owner
from open_scheduler_app.organizations import (
    ACCOUNTS_TO_FORGET,
    add_member,
    add_owner,
    auto_join,
    forget_account,
    remove_membership,
)
from open_scheduler_app.storage import (
    InvitationRow,
    MembershipRow,
    OrganizationRow,
    SettingRow,
    UserRow,
    reading,
    writing,
)
from open_scheduler_app.users import delete_user

from .conftest import World

APP = "/api/app/v1"
SECRET = "bob@x.example said something"


class Ended(Exception):
    sqlstate = "40P01"


@dataclass
class Place:
    world: World
    alice: UserRow  # the owner of both organizations, and an instance admin
    bob: UserRow  # a member of both, with a role in each
    acme: uuid.UUID
    globex: uuid.UUID

    def held(self, organization: uuid.UUID, user_id: uuid.UUID | None = None) -> int:
        with self.world.state.scheduler.db.session(str(organization)) as s:
            theirs = RoleAssignment.principal_id == str(user_id or self.bob.id)
            return s.scalar(select(func.count()).select_from(RoleAssignment).where(theirs)) or 0

    def give(self, organization: uuid.UUID) -> None:
        with self.world.state.scheduler.session(str(organization), User(id=str(self.alice.id))) as ss:
            role = ss.roles.create(RoleIn(name=f"R{uuid.uuid4()}", permissions=["workspace.view"]))  # type: ignore[arg-type]
            principal = Principal(kind="user", id=str(self.bob.id))
            ss.role_assignments.create(RoleAssignmentIn(role_id=role.id, principal=principal))

    def pending(self) -> set[tuple[str, str]]:
        with reading(self.world.database) as s:
            noted = select(SettingRow.value).where(SettingRow.key.startswith(ACCOUNTS_TO_FORGET, autoescape=True))
            return {(entry["tenant_id"], entry["user_id"]) for entry in s.scalars(noted) if entry}

    def an_hour_later(self) -> None:
        self.world.clock.advance(timedelta(hours=2))
        assert housekeeping(self.world.state)

    def remove(self) -> Any:
        session = self.world.sign_in(self.alice, self.acme)
        path = f"{APP}/organization/members/{self.bob.id}"
        return self.world.call("DELETE", path, session=session, organization=self.acme)


@pytest.fixture
def place(world: World) -> Place:
    alice, bob = world.user("alice@x.example", "Alice", instance_admin=True), world.user("bob@x.example", "Bob")
    acme, globex = sorted([world.organization("Acme", alice), world.organization("Globex", alice)])
    found = Place(world, alice, bob, acme, globex)
    for organization in (acme, globex):
        world.state.scheduler.bootstrap_owner(str(organization), str(alice.id))
        found.give(organization)
    with writing(world.database) as s:
        for organization in (acme, globex):
            s.add(MembershipRow(organization_id=organization, user_id=bob.id, joined_at=world.clock.now()))
    return found


def fails_in(place: Place, patch: pytest.MonkeyPatch, organization: uuid.UUID, error: BaseException) -> None:
    """The plugins' part of the purge raises in this organization, when the library's part is done; not in the dry run
    that comes before a member is removed."""
    plugins = place.world.state.scheduler.plugins
    real = plugins.purge_user

    def purge_user(context: Any, user_id: str) -> dict[str, int]:
        with reading(place.world.database) as s:
            member = s.get(MembershipRow, (organization, uuid.UUID(user_id))) is not None
        if context.tenant_id == str(organization) and not member:
            raise error
        return real(context, user_id)

    patch.setattr(plugins, "purge_user", purge_user)


@pytest.mark.parametrize("error", [RuntimeError(SECRET), OperationalError("DELETE", {}, Ended(SECRET))])
def test_a_deleted_account_is_forgotten_everywhere_in_the_end(
    place: Place, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, error: Exception
) -> None:
    session = place.world.sign_in(place.alice)
    with monkeypatch.context() as patch, caplog.at_level(logging.INFO, logger="open_scheduler_app"):
        fails_in(place, patch, place.acme, error)
        answer = place.world.call("DELETE", f"{APP}/instance/users/{place.bob.id}", session=session)
        assert answer.status_code == 204, answer.text  # the account is gone
        assert (place.held(place.acme), place.held(place.globex)) == (1, 0)
        assert place.pending() == {(str(place.acme), str(place.bob.id))}
        place.an_hour_later()  # it fails again
        assert place.pending() == {(str(place.acme), str(place.bob.id))}
    assert str(place.bob.id) in caplog.text and SECRET not in caplog.text and "bob@" not in caplog.text
    place.an_hour_later()
    assert place.held(place.acme) == 0 and place.pending() == set()


def test_a_removed_member_is_forgotten_in_the_end(place: Place, monkeypatch: pytest.MonkeyPatch) -> None:
    with monkeypatch.context() as patch:
        fails_in(place, patch, place.acme, RuntimeError("no"))
        assert place.remove().status_code == 204
    assert (place.held(place.acme), place.held(place.globex)) == (1, 1)
    place.an_hour_later()
    assert (place.held(place.acme), place.held(place.globex)) == (0, 1)  # still a member there
    assert place.pending() == set()


def test_a_server_that_stops_in_between_goes_on_later(place: Place, monkeypatch: pytest.MonkeyPatch) -> None:
    with monkeypatch.context() as patch, pytest.raises(KeyboardInterrupt):
        fails_in(place, patch, place.acme, KeyboardInterrupt())
        delete_user(place.world.state, place.bob.id)
    assert (place.held(place.acme), place.held(place.globex)) == (1, 1)
    place.an_hour_later()
    assert (place.held(place.acme), place.held(place.globex)) == (0, 0)


def test_nothing_is_noted_when_the_library_forgot_them(place: Place) -> None:
    assert place.remove().status_code == 204
    assert place.held(place.acme) == 0 and place.pending() == set()


@pytest.mark.parametrize("when", ["before the repeat", "once the repeat has begun"])
def test_who_came_back_keeps_what_they_were_given(place: Place, monkeypatch: pytest.MonkeyPatch, when: str) -> None:
    """An owner gets the library's role before the membership: the repeat may see neither, or only the role."""
    state = place.world.state
    with monkeypatch.context() as patch:
        fails_in(place, patch, place.acme, RuntimeError("no"))
        assert place.remove().status_code == 204
    if when == "before the repeat":
        add_owner(state, place.acme, place.bob.id)
        assert place.pending() == set()
    else:
        real, begun = state.scheduler.purge_user, list[None]()

        def late(*given: Any, **more: Any) -> Any:
            if not begun:
                begun.append(None)
                add_owner(state, place.acme, place.bob.id)
            return real(*given, **more)

        monkeypatch.setattr(state.scheduler, "purge_user", late)
    place.an_hour_later()
    assert place.held(place.acme) == 1  # the owner's role, and not the one from before
    assert str(place.bob.id) in state.scheduler.owner_ids(str(place.acme))


def test_who_comes_back_while_the_repeat_runs_waits_for_it(place: Place, monkeypatch: pytest.MonkeyPatch) -> None:
    state = place.world.state
    with monkeypatch.context() as patch:
        fails_in(place, patch, place.acme, RuntimeError("no"))
        assert place.remove().status_code == 204
    real, joining = state.scheduler.plugins.purge_user, list[threading.Thread]()
    waited: list[bool] = []

    def slowly(context: Any, user_id: str) -> dict[str, int]:
        if not joining:
            joining.append(threading.Thread(target=add_owner, args=(state, place.acme, place.bob.id)))
            joining[0].start()
            joining[0].join(1)
            waited.append(joining[0].is_alive())
        return real(context, user_id)

    monkeypatch.setattr(state.scheduler.plugins, "purge_user", slowly)
    place.an_hour_later()
    joining[0].join(30)
    assert waited == [True]
    assert str(place.bob.id) in state.scheduler.owner_ids(str(place.acme))
    assert place.pending() == set()


def test_an_owner_whose_account_wasnt_made_goes_once_another_can_admin(place: Place) -> None:
    """The library keeps an organization's last admin: the repeat goes on until there is another."""
    state, nobody, initech = place.world.state, uuid.uuid4(), uuid.uuid4()
    with writing(place.world.database) as s:
        s.add(OrganizationRow(id=initech, name="Initech", created_at=place.world.clock.now()))
    state.scheduler.bootstrap_owner(str(initech), str(nobody))
    forget_owner(state, initech, nobody)
    place.an_hour_later()
    assert place.held(initech, nobody) == 1 and place.pending() == {(str(initech), str(nobody))}
    add_owner(state, initech, place.alice.id)
    place.an_hour_later()
    assert place.held(initech, nobody) == 0 and place.pending() == set()


def test_an_address_joins_the_other_organizations_all_the_same(place: Place, monkeypatch: pytest.MonkeyPatch) -> None:
    """The address is verified by then: an error would say that nothing was saved."""
    state, dora = place.world.state, place.world.user("dora@x.example", "Dora")
    with writing(place.world.database) as s:
        for organization in (place.acme, place.globex):
            found = s.get(OrganizationRow, organization)
            assert found is not None
            found.auto_join_domains = ["x.example"]
    fails_in(place, monkeypatch, place.acme, RuntimeError("no"))
    assert auto_join(state, dora.id) == [place.globex]


def test_two_accounts_deleted_at_once_are_both_noted(place: Place, monkeypatch: pytest.MonkeyPatch) -> None:
    """The first ever makes the list, and so may the second at that moment."""
    carol = place.world.user("carol@x.example", "Carol")
    with writing(place.world.database) as s:
        s.add(MembershipRow(organization_id=place.globex, user_id=carol.id, joined_at=place.world.clock.now()))

    def broken(*given: Any, **more: Any) -> None:
        raise LastAdmin("no", code="role_assignment.last_admin")

    monkeypatch.setattr(place.world.state.scheduler, "purge_user", broken)
    outcomes: list[Any] = []
    barrier = threading.Barrier(2)

    def deleting(user_id: uuid.UUID) -> Callable[[], None]:
        def run() -> None:
            barrier.wait()
            try:
                outcomes.append(delete_user(place.world.state, user_id))
            except Exception as error:
                outcomes.append(error)

        return run

    threads = [threading.Thread(target=deleting(user.id)) for user in (place.bob, carol)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(30)
    assert outcomes == [None, None]
    assert {user for _, user in place.pending()} == {str(place.bob.id), str(carol.id)}


@pytest.mark.parametrize("where", ["in another organization", "in the same one"])
def test_a_purge_that_takes_long_holds_up_nobody_elses_removal(
    place: Place, monkeypatch: pytest.MonkeyPatch, where: str
) -> None:
    """A purge waits for a long write of its tenant, such as an import; a removal beside it doesn't wait for the purge.
    Its parts are called here, not the route: in another organization the app's write and the library's part; in the
    same one the app's write alone (`remove_membership`), so nothing is shown of the library's, which may wait."""
    world = place.world
    if world.database.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    organization = place.globex if where == "in another organization" else place.acme
    carol = world.user("carol@x.example", "Carol")
    with writing(world.database) as s:
        s.add(MembershipRow(organization_id=organization, user_id=carol.id, joined_at=world.clock.now()))
    plugins, there, go_on = world.state.scheduler.plugins, threading.Event(), threading.Event()
    real = plugins.purge_user

    def held(context: Any, user_id: str) -> dict[str, int]:
        if user_id == str(place.bob.id):
            there.set()
            go_on.wait(30)
        return real(context, user_id)

    monkeypatch.setattr(plugins, "purge_user", held)
    with writing(world.database) as s:
        remove_membership(s, place.acme, place.bob.id)

    def removing() -> None:
        with writing(world.database) as s:
            remove_membership(s, organization, carol.id)
        if organization != place.acme:
            assert forget_account(world.state, organization, carol.id)

    purging = threading.Thread(target=forget_account, args=(world.state, place.acme, place.bob.id))
    second = threading.Thread(target=removing)
    purging.start()
    try:
        assert there.wait(10)
        second.start()
        second.join(5)
        waits = second.is_alive()
    finally:
        go_on.set()
        purging.join(30)
        second.join(30)
    assert not waits
    assert place.held(place.acme) == 0
    place.an_hour_later()
    assert place.pending() == set()


def test_an_owner_role_not_taken_back_from_a_member_is_never_repeated(place: Place) -> None:
    """The provider's own organization can take in an account whose owner invitation to it was withdrawn meanwhile. The
    library keeps its last admin's role, and a repeat would take what the member was given since."""
    state, initech = place.world.state, uuid.uuid4()
    with writing(place.world.database) as s:
        s.add(OrganizationRow(id=initech, name="Initech", created_at=place.world.clock.now()))
        s.flush()
        s.add(MembershipRow(organization_id=initech, user_id=place.bob.id, joined_at=place.world.clock.now()))
    state.scheduler.bootstrap_owner(str(initech), str(place.bob.id))
    forget_owner(state, initech, place.bob.id)
    assert place.pending() == set()
    state.scheduler.bootstrap_owner(str(initech), str(place.alice.id))
    place.an_hour_later()
    assert place.held(initech) == 1
    forget_owner(state, initech, place.bob.id)  # with another admin there, it goes at once, as before
    assert place.held(initech) == 0


def test_an_organization_joined_while_the_account_is_deleted_forgets_it_too(
    place: Place, monkeypatch: pytest.MonkeyPatch
) -> None:
    state, initech = place.world.state, place.world.organization("Initech", place.alice)
    state.scheduler.bootstrap_owner(str(initech), str(place.alice.id))
    real, asked = admin_principals, list[None]()

    def meanwhile(*given: Any) -> Any:
        if not asked:
            asked.append(None)
            place.give(initech)
            with writing(place.world.database) as s:
                add_member(s, initech, place.bob.id, clock=place.world.clock)
        return real(*given)

    monkeypatch.setattr("open_scheduler_app.users.admin_principals", meanwhile)
    delete_user(state, place.bob.id)
    assert [place.held(organization) for organization in (place.acme, place.globex, initech)] == [0, 0, 0]
    assert place.pending() == set()


@pytest.mark.parametrize("how", ["an invitation", "the instance admin"])
def test_who_is_removed_while_they_become_an_owner_is_one(
    place: Place, monkeypatch: pytest.MonkeyPatch, how: str
) -> None:
    """They were still a member when their leftovers were looked for, and the removal then took the new owner's role."""
    world, state = place.world, place.world.state
    real, removed = state.scheduler.bootstrap_owner, list[None]()

    def meanwhile(tenant_id: str, user_id: str) -> Any:
        done = real(tenant_id, user_id)
        if not removed:
            removed.append(None)
            with writing(world.database) as s:
                remove_membership(s, place.acme, place.bob.id)
            assert forget_account(state, place.acme, place.bob.id)
        return done

    monkeypatch.setattr(state.scheduler, "bootstrap_owner", meanwhile)
    if how == "an invitation":
        with writing(world.database) as s:  # from before they joined: a member can't be invited
            membership = s.get(MembershipRow, (place.acme, place.bob.id))
            assert membership is not None
            s.delete(membership)
            s.flush()
            _, code = invitations.create(
                s,
                organization_id=place.acme,
                email="bob@x.example",
                invited_by=place.alice.id,
                owner=True,
                clock=world.clock,
            )
            s.add(MembershipRow(organization_id=place.acme, user_id=place.bob.id, joined_at=world.clock.now()))
        body, session = {"code": world.secrets.secret(code)}, world.sign_in(place.bob, place.globex)
        answer = world.call("POST", f"{APP}/invitations/accept", body, session=session)
        assert answer.status_code == 200, answer.text
    else:
        add_owner(state, place.acme, place.bob.id)
    with reading(world.database) as s:
        assert s.get(MembershipRow, (place.acme, place.bob.id)) is not None
    assert str(place.bob.id) in state.scheduler.owner_ids(str(place.acme))


@pytest.mark.parametrize("before", ["nobody", "a member", "an owner"])
def test_a_refused_acceptance_leaves_no_owner_role_it_gave(
    place: Place, monkeypatch: pytest.MonkeyPatch, before: str
) -> None:
    """The owner invitation is withdrawn between the library's role and the write that uses the code: what they held
    before stays, and nothing more."""
    world, state = place.world, place.world.state
    code = owner_code(place)
    if before == "nobody":
        with writing(world.database) as s:
            remove_membership(s, place.acme, place.bob.id)
        assert forget_account(state, place.acme, place.bob.id)
    elif before == "an owner":
        state.scheduler.bootstrap_owner(str(place.acme), str(place.bob.id))
    held = place.held(place.acme)

    def withdrawn() -> None:
        with writing(world.database) as s:
            s.execute(delete(InvitationRow).where(InvitationRow.organization_id == place.acme))

    after_the_role(place, monkeypatch, withdrawn)
    answer = accept_owner(place, code)
    assert (answer.status_code, answer.json()["code"]) == (400, "invitation.invalid")
    assert place.held(place.acme) == held
    owners = state.scheduler.owner_ids(str(place.acme))
    assert (str(place.bob.id) in owners) is (before == "an owner") and str(place.alice.id) in owners
    assert place.pending() == set()


def test_an_acceptance_that_breaks_leaves_no_owner_role_it_gave(place: Place, monkeypatch: pytest.MonkeyPatch) -> None:
    """Not a refusal, but the write failing for any other reason, a database that went away: the same."""
    code, held = owner_code(place), place.held(place.acme)

    def broken(*_: Any, **__: Any) -> Any:
        raise RuntimeError("the write broke")

    monkeypatch.setattr(invitations, "accept", broken)
    with pytest.raises(RuntimeError, match="the write broke"):
        accept_owner(place, code)
    assert place.held(place.acme) == held
    assert str(place.bob.id) not in place.world.state.scheduler.owner_ids(str(place.acme))


def test_a_second_acceptance_of_the_same_code_keeps_the_first_ones_owner(
    place: Place, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Pressed twice: the request that gave the role loses the code to the other, which made them the owner."""
    code = owner_code(place)
    first = list[Any]()
    after_the_role(place, monkeypatch, lambda: first.append(accept_owner(place, code)))
    second = accept_owner(place, code)
    assert first[0].status_code == 200, first[0].text
    assert (second.status_code, second.json()["code"]) == (409, "invitation.used")
    assert str(place.bob.id) in place.world.state.scheduler.owner_ids(str(place.acme))


def owner_code(place: Place) -> str:
    """The code of an owner invitation to Bob, from before he joined: a member can't be invited."""
    with writing(place.world.database) as s:
        membership = s.get(MembershipRow, (place.acme, place.bob.id))
        assert membership is not None
        s.delete(membership)
        s.flush()
        _, code = invitations.create(
            s,
            organization_id=place.acme,
            email="bob@x.example",
            invited_by=place.alice.id,
            owner=True,
            clock=place.world.clock,
        )
        s.add(MembershipRow(organization_id=place.acme, user_id=place.bob.id, joined_at=place.world.clock.now()))
    return place.world.secrets.secret(code)


def after_the_role(place: Place, monkeypatch: pytest.MonkeyPatch, meanwhile: Callable[[], None]) -> None:
    """`meanwhile` happens once, right after the library gave the owner role."""
    scheduler, done = place.world.state.scheduler, list[None]()
    real = scheduler.bootstrap_owner

    def given(tenant_id: str, user_id: str) -> Any:
        answer = real(tenant_id, user_id)
        if not done:
            done.append(None)
            meanwhile()
        return answer

    monkeypatch.setattr(scheduler, "bootstrap_owner", given)


def accept_owner(place: Place, code: str) -> Any:
    session = place.world.sign_in(place.bob, place.globex)
    return place.world.call("POST", f"{APP}/invitations/accept", {"code": code}, session=session)
