"""Invitations from People (M10 spec §4.2): a member who may invite people (`products.people_invite`, which an
organization admin holds too) invites selected persons by their Email. Each invitation gives no groups or roles of its
own: accepting it makes a member with the products' default roles for an invited employee, given while its inviter may
still invite people. Who can't be invited is skipped with a reason, in one answer."""

import uuid
from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.hooks import User
from open_scheduler.plugins import DefaultRoles, ProductRole
from open_scheduler.schemas import Principal, RoleAssignmentIn, RoleIn
from open_scheduler.storage import Database
from open_scheduler_app import invitations
from open_scheduler_app.api import routes_organization
from open_scheduler_app.storage import InvitationRow, MembershipRow, UserRow, reading, writing

from ..conftest import FakeClock, Secrets
from ..product_plugin import Shelf, desk
from .conftest import World, fragment_code, make_world, problem
from .test_oidc_flow import Flow, flow_world, save
from .test_people_links import APP, Org
from .test_tokens import as_token, make_token

PATH = "/organization/people-invitations"
DESK = "shelf.desk"
EMPLOYEE = f"product:{DESK}:employee"
DAVE = "dave@x.example"  # the test provider's person


def shelf() -> Shelf:
    roles = (
        ProductRole("keeper", "shelf.role.keeper", preset="admin"),
        ProductRole("employee", "shelf.role.keeper", permissions=("workspace.view",)),
    )
    return Shelf(desk(roles=roles, default_roles=DefaultRoles(invited="employee")))


@pytest.fixture
def world(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[World]:
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets, plugins=[shelf()]) as made:
        yield made


class Place(Org):
    """Acme with People and the desks; Hana of HR, who may invite people and nothing else."""

    def __init__(self, world: World) -> None:
        super().__init__(world, "Acme", "alice@x.example")
        self.app("POST", f"/products/{DESK}", {}, expect=201)
        self.hana = self.member("hana@x.example")
        with self.library() as ss:
            inviting = ss.roles.create(RoleIn(name="HR", permissions=["products.people_invite"]))  # type: ignore[arg-type]
            self.hr = ss.role_assignments.create(
                RoleAssignmentIn(role_id=inviting.id, principal=Principal(kind="user", id=str(self.hana.id)))
            ).id

    def library(self) -> Any:
        return self.world.state.scheduler.session(str(self.id), User(id=str(self.admin.id)))

    def invite(self, *people: Any, user: UserRow | None = None, expect: int = 200) -> Any:
        ids = [person["id"] if isinstance(person, dict) else str(person) for person in people]
        return self.app("POST", PATH, {"person_ids": ids}, expect=expect, user=user or self.hana)

    def sent_to(self, address: str) -> list[Any]:
        return [m for m in self.world.outbox.sent if m.kind == "invitation" and m.to == address]

    def roles_of(self, user: UserRow) -> set[str]:
        with self.library() as ss:
            external = {role.id: role.external_id for role in ss.roles.list().items}
            held = [a for a in ss.role_assignments.list().items if a.principal.id == str(user.id)]
            return {str(external[a.role_id]) for a in held}

    def is_member(self, user: UserRow) -> bool:
        with reading(self.world.database) as s:
            return s.get(MembershipRow, (self.id, user.id)) is not None


@pytest.fixture
def acme(world: World) -> Place:
    return Place(world)


def accept(world: World, address: str, *, verified: bool = False) -> tuple[UserRow, Any]:
    sent = [m for m in world.outbox.sent if m.kind == "invitation" and m.to == address]
    code = fragment_code(sent[-1].values["link"])
    user = world.user(address, verified=verified)
    answer = world.call("POST", f"{APP}/invitations/accept", {"code": code}, session=world.sign_in(user))
    return user, answer


def test_hr_invites_a_person(acme: Place) -> None:
    person = acme.person("Pia", "pia@x.example")
    answer = acme.invite(person)
    [invited] = answer["invited"]
    assert answer["skipped"] == [] and invited["person_id"] == person["id"]
    assert len(acme.sent_to("pia@x.example")) == 1
    with reading(acme.world.database) as s:
        row = s.get(InvitationRow, uuid.UUID(invited["invitation_id"]))
        assert row is not None and (row.roles, row.groups, row.from_people) == ([], [], True)
        assert row.invited_by == acme.hana.id
    listed = acme.app("GET", "/organization/invitations", expect=200)["items"]
    assert [(item["email"], item["roles"], item["from_people"]) for item in listed] == [("pia@x.example", [], True)]
    pia, accepted = accept(acme.world, "pia@x.example")
    assert accepted.status_code == 200, accepted.text
    assert acme.is_member(pia)
    assert EMPLOYEE in acme.roles_of(pia)
    assert acme.user_of(person) == str(pia.id)  # the emailed code verified her address


def test_inviting_a_selection_skips_who_cant_be_invited(acme: Place) -> None:
    nobody = acme.lib("POST", "/plugins/products/people", {"name": "No Mail", "fields": {}}, expect=201)
    wrong = acme.person("Wrong", "not an email")
    member = acme.member("max@x.example")
    linked = acme.person("Max", "max@x.example")
    assert acme.user_of(linked) == str(member.id)
    acme.member("uma@x.example", verified=False)
    unverified_member = acme.person("Uma", "uma@x.example")
    pending = acme.person("Pat", "pat@x.example")
    acme.invite(pending)
    good = acme.person("Gil", "Gil@x.example")
    answer = acme.invite(nobody, wrong, linked, unverified_member, pending, good)
    assert answer["skipped"] == [
        {"person_id": nobody["id"], "reason": "no_email"},
        {"person_id": wrong["id"], "reason": "email_invalid"},
        {"person_id": linked["id"], "reason": "linked"},
        {"person_id": unverified_member["id"], "reason": "invited"},
        {"person_id": pending["id"], "reason": "invited"},
    ]
    assert [item["person_id"] for item in answer["invited"]] == [good["id"]]
    assert len(acme.sent_to("pat@x.example")) == 1 and len(acme.sent_to("Gil@x.example")) == 1


def test_another_organizations_person_isnt_found(world: World, acme: Place) -> None:
    beta = Org(world, "Beta", "bert@x.example")
    theirs = beta.person("Theo", "theo@x.example")
    unknown = uuid.uuid4()
    answer = acme.invite(theirs, unknown)
    assert answer == {
        "invited": [],
        "skipped": [
            {"person_id": theirs["id"], "reason": "not_found"},
            {"person_id": str(unknown), "reason": "not_found"},
        ],
    }
    assert acme.sent_to("theo@x.example") == []


def test_the_body_is_checked(acme: Place) -> None:
    same = str(uuid.uuid4())
    for ids in ([], [same, same], [str(uuid.uuid4()) for _ in range(101)]):
        problem_of = acme.app("POST", PATH, {"person_ids": ids}, expect=422, user=acme.hana)
        assert problem_of["code"] == "validation_failed"


def test_a_member_without_the_permission_cant_invite(acme: Place) -> None:
    person = acme.person("Pia", "pia@x.example")
    carl = acme.member("carl@x.example")
    assert acme.invite(person, user=carl, expect=403)["code"] == "forbidden"
    assert acme.sent_to("pia@x.example") == []


def test_an_admin_invitation_still_needs_tenant_admin(acme: Place) -> None:
    refused = acme.app("POST", "/organization/invitations", {"email": "pia@x.example"}, expect=403, user=acme.hana)
    assert refused["code"] == "forbidden"


def test_an_inviter_who_lost_the_permission_invites_nobody(acme: Place) -> None:
    acme.invite(acme.person("Pia", "pia@x.example"))
    with acme.library() as ss:
        ss.role_assignments.delete(acme.hr)
    pia, accepted = accept(acme.world, "pia@x.example")
    problem(accepted, 403, "invitation.not_allowed")
    assert not acme.is_member(pia)


def test_the_limit_stops_the_rest(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> None:
    data = tmp_path / "data"
    with make_world(
        database, clock, data, monkeypatch, secrets, plugins=[shelf()], THROTTLE_INVITATIONS="1/1h"
    ) as world:
        acme = Place(world)
        first, second, third = (acme.person(name, f"{name}@x.example") for name in ("ann", "ben", "cy"))
        answer = acme.invite(first, second, third)
        assert [item["person_id"] for item in answer["invited"]] == [first["id"]]
        assert answer["skipped"] == [
            {"person_id": second["id"], "reason": "limit"},
            {"person_id": third["id"], "reason": "limit"},
        ]
        assert acme.sent_to("ben@x.example") == []


def test_a_people_invitation_with_the_plugin_off_is_refused(acme: Place, monkeypatch: pytest.MonkeyPatch) -> None:
    """People is switched off after the invitation was sent: accepting it is refused, as an inviter who can't give
    it any more, and nobody can invite from People."""
    acme.invite(acme.person("Pia", "pia@x.example"))
    for module in (invitations, routes_organization):  # as a restart with the plugin disabled would answer
        monkeypatch.setattr(module, "people_active", lambda scheduler: False)  # pyright: ignore[reportUnknownLambdaType]
    pia, accepted = accept(acme.world, "pia@x.example")
    problem(accepted, 403, "invitation.not_allowed")
    assert not acme.is_member(pia)
    assert acme.invite(uuid.uuid4(), user=acme.admin, expect=404)["code"] == "people.unavailable"


def test_a_read_only_token_cant_invite(acme: Place) -> None:
    token = make_token(acme.world, acme.world.sign_in(acme.admin, acme.id), read_only=True)
    answer = as_token(acme.world, "POST", f"{APP}{PATH}", token, {"person_ids": [str(uuid.uuid4())]})
    problem(answer, 403, "token.read_only")


def test_a_people_invitation_accepted_through_oidc_gets_default_roles(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> None:
    made, idp, fetches = flow_world(database, clock, tmp_path, monkeypatch, secrets, providers=[], plugins=[shelf()])
    with made as world:
        save(world)
        acme = Place(world)
        person = acme.person("Dave", DAVE)
        acme.invite(person)
        world.client.cookies.clear()
        Flow(world, idp, fetches).sign_in()
        with reading(world.database) as s:
            dave = s.scalar(select(UserRow).where(UserRow.email_key == DAVE))
        assert dave is not None and acme.is_member(dave)
        assert EMPLOYEE in acme.roles_of(dave)
        assert acme.user_of(person) == str(dave.id)


# --- the invited person must still be in People when it's accepted ----------------------------------------------------


def handed_code(acme: Place, person: Any) -> str:
    """HR invites the person; an organization admin makes the link to pass on, as on a server that sends no email."""
    [invited] = acme.invite(person)["invited"]
    path = f"/organization/invitations/{invited['invitation_id']}/link"
    return fragment_code(acme.app("POST", path, expect=200)["link"])


@pytest.mark.parametrize("has_account", [False, True], ids=["a new account", "an account they had"])
@pytest.mark.parametrize("address", ["pia@x.example", "Pia@X.example"], ids=["as in People", "in another case"])
def test_a_link_passed_on_makes_its_person_the_account(acme: Place, has_account: bool, address: str) -> None:
    """Without an email server nobody's address is ever verified: whom the invitation was made for is known all the
    same, as an admin handed its link to them. Their address stays unverified."""
    person = acme.person("Pia", "pia@x.example")
    code = handed_code(acme, person)
    if has_account:
        session = acme.world.sign_in(acme.world.user(address, verified=False))
        answer = acme.world.call("POST", f"{APP}/invitations/accept", {"code": code}, session=session)
    else:
        body = {"email": address, "password": "a long enough password 2026", "name": "Pia", "invitation": code}
        answer = acme.world.call("POST", f"{APP}/auth/sign-up", body)
    assert answer.status_code == 200, answer.text
    with reading(acme.world.database) as s:
        pia = s.scalars(select(UserRow).where(UserRow.email_key == "pia@x.example")).one()
        assert pia.email_verified_at is None
    assert acme.user_of(person) == str(pia.id)


def test_a_link_passed_on_leaves_a_person_who_has_an_account(acme: Place) -> None:
    """An admin linked another account to the person meanwhile: the link that's passed on takes nothing from it."""
    person = acme.person("Pia", "pia@x.example")
    code = handed_code(acme, person)
    other = acme.member("other@x.example")
    path = f"/plugins/products/people/{person['id']}/link"
    acme.lib("POST", path, {"user_id": str(other.id)}, expect=200)
    session = acme.world.sign_in(acme.world.user("pia@x.example", verified=False))
    answer = acme.world.call("POST", f"{APP}/invitations/accept", {"code": code}, session=session)
    assert answer.status_code == 200, answer.text
    assert acme.user_of(person) == str(other.id)


def accept_handed(acme: Place, person: Any) -> UserRow:
    """The person joins with the link passed on, their email unverified; the job that links them hasn't run."""
    code = handed_code(acme, person)
    pia = acme.world.user("pia@x.example", verified=False)
    session = acme.world.sign_in(pia)
    answer = acme.world.call("POST", f"{APP}/invitations/accept", {"code": code}, session=session)
    assert answer.status_code == 200, answer.text
    return pia


@pytest.mark.parametrize("gone", ["removed", "disabled"])
def test_a_link_passed_on_links_nobody_who_is_gone_when_the_job_runs(acme: Place, gone: str) -> None:
    """The row alone is taken here, not the removal's own purge, which would unlink them in any case."""
    person = acme.person("Pia", "pia@x.example")
    pia = accept_handed(acme, person)
    with writing(acme.world.database) as s:
        if gone == "removed":
            membership = s.get(MembershipRow, (acme.id, pia.id))
            assert membership is not None
            s.delete(membership)
        else:
            user = s.get(UserRow, pia.id)
            assert user is not None
            user.disabled_at = acme.world.clock.now()
    assert acme.user_of(person) is None


def test_a_link_passed_on_links_in_its_own_organization_only(world: World, acme: Place) -> None:
    """The same Email in another organization, which they're a member of too: nobody there made the link for them."""
    other = Org(world, "Other", "olga@x.example")
    there = other.person("Pia", "pia@x.example")
    person = acme.person("Pia", "pia@x.example")
    pia = accept_handed(acme, person)
    with writing(world.database) as s:
        s.add(MembershipRow(organization_id=other.id, user_id=pia.id, joined_at=world.clock.now()))
    assert acme.user_of(person) == str(pia.id)
    assert other.user_of(there) is None


def remove(acme: Place, person: Any) -> None:
    acme.lib("POST", f"/plugins/products/people/{person['id']}/remove", expect=200)


def sign_up(world: World, address: str) -> Any:
    sent = [m for m in world.outbox.sent if m.kind == "invitation" and m.to == address]
    body = {
        "email": address,
        "password": "a long enough password 2026",
        "name": "Pia",
        "invitation": fragment_code(sent[-1].values["link"]),
    }
    return world.call("POST", f"{APP}/auth/sign-up", body)


def test_a_removed_persons_invitation_lets_nobody_in(acme: Place) -> None:
    """Whoever removes a person may not see their invitation (`products.people_manage` without
    `products.people_invite`), so the server refuses it."""
    person = acme.person("Pia", "pia@x.example")
    acme.invite(person)
    remove(acme, person)
    pia, accepted = accept(acme.world, "pia@x.example")
    problem(accepted, 403, "invitation.not_allowed")
    assert not acme.is_member(pia) and acme.roles_of(pia) == set()


def test_a_removed_persons_invitation_makes_no_account(acme: Place) -> None:
    person = acme.person("Pia", "pia@x.example")
    acme.invite(person)
    remove(acme, person)
    problem(sign_up(acme.world, "pia@x.example"), 403, "invitation.not_allowed")
    with reading(acme.world.database) as s:
        assert s.scalar(select(UserRow).where(UserRow.email_key == "pia@x.example")) is None


def test_a_removed_persons_invitation_isnt_accepted_through_oidc(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> None:
    made, idp, fetches = flow_world(database, clock, tmp_path, monkeypatch, secrets, providers=[], plugins=[shelf()])
    with made as world:
        save(world)
        acme = Place(world)
        person = acme.person("Dave", DAVE)
        acme.invite(person)
        remove(acme, person)
        world.client.cookies.clear()
        Flow(world, idp, fetches).sign_in()
        with reading(world.database) as s:
            dave = s.scalar(select(UserRow).where(UserRow.email_key == DAVE))
        assert dave is None  # nothing else lets them in: no account either


@pytest.mark.parametrize(("days", "joins"), [(1, True), (-1, False)], ids=["still here", "has left"])
def test_a_leaver_joins_until_they_have_left(acme: Place, days: int, joins: bool) -> None:
    """As inviting does (`invitation_targets`): someone whose Left date is ahead still works here."""
    person = acme.person("Pia", "pia@x.example")
    acme.invite(person)
    until = (acme.world.clock.now() + timedelta(days=days)).date().isoformat()
    acme.lib("PATCH", f"/resources/{person['id']}", {"active_until": until}, expect=200)
    pia, accepted = accept(acme.world, "pia@x.example")
    if joins:
        assert accepted.status_code == 200, accepted.text
    else:
        problem(accepted, 403, "invitation.not_allowed")
    assert acme.is_member(pia) is joins


@pytest.mark.parametrize("email", ["pia.right@x.example", None], ids=["corrected", "cleared"])
def test_an_invitation_ends_with_the_email_it_went_to(acme: Place, email: str | None) -> None:
    """A mistyped Email, corrected after inviting: whoever reads the first address isn't the person."""
    person = acme.person("Pia", "pia@x.example")
    acme.invite(person)
    acme.lib("PATCH", f"/plugins/products/people/{person['id']}", {"fields": {"email": email}}, expect=200)
    pia, accepted = accept(acme.world, "pia@x.example")
    problem(accepted, 403, "invitation.not_allowed")
    assert not acme.is_member(pia)


def test_an_invitation_stands_when_its_email_is_only_written_another_way(acme: Place) -> None:
    person = acme.person("Pia", "pia@x.example")
    acme.invite(person)
    acme.lib("PATCH", f"/plugins/products/people/{person['id']}", {"fields": {"email": "Pia@X.example"}}, expect=200)
    pia, accepted = accept(acme.world, "pia@x.example")
    assert accepted.status_code == 200, accepted.text
    assert acme.is_member(pia)


# --- what an inviter sees of their invitations, and withdrawing one -------------------------------------------------


def pending_of(acme: Place, user: UserRow | None = None) -> list[Any]:
    return acme.app("GET", PATH, expect=200, user=user or acme.hana)["items"]


def test_an_invitation_remembers_its_person(acme: Place) -> None:
    pia = acme.person("Pia", "pia@x.example")
    [invited] = acme.invite(pia)["invited"]
    [item] = pending_of(acme)
    assert set(item) == {"id", "person_id", "created_at", "expires_at", "gone"}  # no Email: an inviter may not read it
    assert item["gone"] is False
    assert (item["id"], item["person_id"]) == (invited["invitation_id"], pia["id"])
    with reading(acme.world.database) as s:
        row = s.get(InvitationRow, uuid.UUID(invited["invitation_id"]))
        assert row is not None and row.person_id == pia["id"]


def test_hr_withdraws_an_invitation(acme: Place) -> None:
    [invited] = acme.invite(acme.person("Pia", "pia@x.example"))["invited"]
    acme.app("DELETE", f"{PATH}/{invited['invitation_id']}", expect=204)
    assert pending_of(acme) == []
    pia, accepted = accept(acme.world, "pia@x.example")
    assert accepted.status_code == 400 and not acme.is_member(pia)
    gone = acme.app("DELETE", f"{PATH}/{invited['invitation_id']}", expect=404)
    assert gone["code"] == "invitation.not_found"


def test_an_invitation_outlives_its_person(acme: Place) -> None:
    pia = acme.person("Pia", "pia@x.example")
    [invited] = acme.invite(pia)["invited"]
    ola = acme.person("Ola", "ola@x.example")
    acme.invite(ola)
    acme.lib("POST", f"/plugins/products/people/{pia['id']}/remove", expect=200)
    # Still there, so it can be withdrawn; the server says whose person is gone, so People lists them apart.
    assert {item["person_id"]: item["gone"] for item in pending_of(acme)} == {pia["id"]: True, ola["id"]: False}
    acme.app("DELETE", f"{PATH}/{invited['invitation_id']}", expect=204)


def test_only_invitations_from_people_are_listed(acme: Place) -> None:
    acme.invite(acme.person("Pia", "pia@x.example"))
    own = acme.app("POST", "/organization/invitations", {"email": "olaf@x.example"}, expect=201, user=acme.admin)
    assert [item["person_id"] for item in pending_of(acme, acme.admin)] == [pending_of(acme)[0]["person_id"]]
    refused = acme.app("DELETE", f"{PATH}/{own['id']}", expect=404)
    assert refused["code"] == "invitation.not_found"
    assert len(acme.app("GET", "/organization/invitations", expect=200, user=acme.admin)["items"]) == 2


def test_a_member_without_the_permission_lists_nothing(acme: Place) -> None:
    [invited] = acme.invite(acme.person("Pia", "pia@x.example"))["invited"]
    max_ = acme.member("max@x.example")
    acme.app("GET", PATH, expect=403, user=max_)
    acme.app("DELETE", f"{PATH}/{invited['invitation_id']}", expect=403, user=max_)
    assert len(pending_of(acme)) == 1


def test_answered_and_expired_invitations_arent_listed(acme: Place) -> None:
    acme.invite(acme.person("Pia", "pia@x.example"), acme.person("Ben", "ben@x.example"))
    _, accepted = accept(acme.world, "pia@x.example")
    assert accepted.status_code == 200, accepted.text
    [ben] = pending_of(acme)
    acme.world.clock.advance(timedelta(days=8))
    assert pending_of(acme) == []  # past the organization's `invitation_days` (7 by default)
    acme.app("DELETE", f"{PATH}/{ben['id']}", expect=404)


def test_people_invitations_without_the_plugin(acme: Place, monkeypatch: pytest.MonkeyPatch) -> None:
    [invited] = acme.invite(acme.person("Pia", "pia@x.example"))["invited"]
    monkeypatch.setattr(routes_organization, "people_active", lambda scheduler: False)  # pyright: ignore[reportUnknownLambdaType]
    assert acme.app("GET", PATH, expect=404)["code"] == "people.unavailable"
    assert acme.app("DELETE", f"{PATH}/{invited['invitation_id']}", expect=404)["code"] == "people.unavailable"


def test_another_organizations_invitation_isnt_ours(acme: Place) -> None:
    gus = acme.world.user("gus@x.example", "Gus Globex")
    globex = acme.world.organization("Globex", gus)
    with writing(acme.world.database) as s:
        theirs, _ = invitations.create(
            s,
            organization_id=globex,
            email="gil@x.example",
            invited_by=gus.id,
            from_people=True,
            person_id=uuid.uuid4(),
            clock=acme.world.clock,
        )
    assert pending_of(acme) == []
    assert acme.app("DELETE", f"{PATH}/{theirs.id}", expect=404)["code"] == "invitation.not_found"
    with reading(acme.world.database) as s:
        assert s.get(InvitationRow, theirs.id) is not None
