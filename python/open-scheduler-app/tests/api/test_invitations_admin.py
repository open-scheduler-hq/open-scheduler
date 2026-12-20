"""Invitations that give groups and roles (M7 spec §6.4, §6.5): made, listed, renewed and withdrawn by an organization's
admins; checked as the admin gives them, and again as the inviter when they're accepted, by signing up or signed in. On
SQLite every test also shows accepting nests no writer (`WriterWatch`)."""

import uuid
from datetime import datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import delete, func, select, update

from open_scheduler.storage.models import Event
from open_scheduler_app import invitations
from open_scheduler_app.storage import (
    GroupRow,
    InvitationRow,
    MembershipRow,
    OrganizationRow,
    UserRow,
    reading,
    writing,
)

from ..helpers import LOCAL, PASSWORD
from . import test_organization_admin as _admin
from .conftest import World, problem
from .test_organization_admin import APP, Acme, snapshot

acme = _admin.acme

DAVE = "dave@x.example"
HOWS = ["sign_up", "signed_in"]


def invite(acme: Acme, user: UserRow, email: str = DAVE, *, groups: Any = (), roles: Any = ()) -> Any:
    body = {"email": email, "groups": [str(group) for group in groups], "roles": list(roles)}
    return acme.call(user, "POST", "/organization/invitations", body)


def made(acme: Acme, user: UserRow, email: str = DAVE, **more: Any) -> dict[str, Any]:
    response = invite(acme, user, email, **more)
    assert response.status_code == 201, response.text
    return response.json()


def role(role_id: uuid.UUID, workspace_id: Any = None) -> dict[str, Any]:
    return {"role_id": str(role_id)} | ({"workspace_id": str(workspace_id)} if workspace_id is not None else {})


def workspace(acme: Acme, name: str = "Lab") -> uuid.UUID:
    made = acme.world.call(
        "POST", "/api/v1/workspaces", {"name": name}, session=acme.session(acme.alice), organization=acme.id
    )
    assert made.status_code == 201, made.text
    return uuid.UUID(made.json()["id"])


def code_in(world: World, link: str) -> str:
    assert link.startswith(f"{LOCAL}/invitation#code="), link
    return world.secrets.secret(link.split("#code=", 1)[1])


def emailed(world: World, email: str = DAVE) -> str:
    """The code of the last invitation emailed to `email`."""
    links = [m.values["link"] for m in world.outbox.sent if m.kind == "invitation" and m.to.lower() == email.lower()]
    assert links, "no invitation was emailed"
    return code_in(world, links[-1])


def handed(acme: Acme, user: UserRow, invitation: str) -> str:
    """The code of a link `user` asked for (`/link`)."""
    linked = acme.call(user, "POST", f"/organization/invitations/{invitation}/link")
    assert linked.status_code == 200, linked.text
    assert set(linked.json()) == {"link"}
    return code_in(acme.world, linked.json()["link"])


def inspect(world: World, code: str) -> Any:
    return world.call("POST", f"{APP}/invitations/inspect", {"code": code})


def user_by(world: World, email: str) -> UserRow | None:
    with reading(world.database) as s:
        return s.scalar(select(UserRow).where(func.lower(UserRow.email) == email.lower()))


def accept(world: World, how: str, email: str, code: str) -> Any:
    """Accept by signing up with the code, or signed in as the account `email` has."""
    if how == "sign_up":
        body = {"email": email, "password": PASSWORD, "name": "Dave", "invitation": code}
        return world.call("POST", f"{APP}/auth/sign-up", body)
    user = user_by(world, email)
    assert user is not None
    return world.call("POST", f"{APP}/invitations/accept", {"code": code}, session=world.sign_in(user))


def accepted(world: World, how: str, email: str, code: str) -> UserRow:
    response = accept(world, how, email, code)
    assert response.status_code == 200, response.text
    user = user_by(world, email)
    assert user is not None
    return user


def listed(acme: Acme, user: UserRow) -> list[dict[str, Any]]:
    response = acme.call(user, "GET", "/organization/invitations")
    assert response.status_code == 200, response.text
    return response.json()["items"]


def held(acme: Acme, user: UserRow) -> set[tuple[uuid.UUID, uuid.UUID | None]]:
    return {(a.role_id, a.workspace_id) for a in acme.assignments() if a.principal_id == str(user.id)}


def invitation_rows(world: World) -> int:
    with reading(world.database) as s:
        return s.scalar(select(func.count()).select_from(InvitationRow)) or 0


def when(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


# --- making one -------------------------------------------------------------------------------------------------------


def test_making_an_invitation(acme: Acme) -> None:
    world = acme.world
    team = acme.group("Team")
    lab = workspace(acme)
    body = made(acme, acme.alice, groups=[team], roles=[role(acme.viewer_role, lab), role(acme.private_role)])
    assert set(body) == {
        "id",
        "email",
        "groups",
        "roles",
        "invited_by",
        "created_at",
        "ends_at",
        "ended",
        "from_people",
    }
    assert body["from_people"] is False
    assert (body["email"], body["groups"], body["invited_by"], body["ended"]) == (
        DAVE,
        [str(team)],
        str(acme.alice.id),
        False,
    )
    assert body["roles"] == [
        {"role_id": str(acme.viewer_role), "workspace_id": str(lab)},
        {"role_id": str(acme.private_role), "workspace_id": None},
    ]
    assert when(body["created_at"]) == world.clock.now()
    assert when(body["ends_at"]) == world.clock.now() + timedelta(days=7)
    [mail] = [m for m in world.outbox.sent if m.kind == "invitation"]
    assert mail.to == DAVE and set(mail.values) == {"link", "organization", "invited_by"}
    assert (mail.values["organization"], mail.values["invited_by"]) == ("Acme", "Alice Acme")
    assert (mail.organization_id, mail.to_name) == (acme.id, None)  # in the organization's language (part E)
    code = emailed(world)
    assert code not in str(body)
    found = inspect(world, code)
    assert found.status_code == 200 and found.json()["organization_name"] == "Acme"
    assert [item["id"] for item in listed(acme, acme.bob)] == [body["id"]]


def test_an_invitation_lasts_the_organizations_invitation_days(acme: Acme) -> None:
    assert acme.call(acme.alice, "PATCH", "/organization", {"invitation_days": 3}).status_code == 200
    body = made(acme, acme.alice)
    assert when(body["ends_at"]) == acme.world.clock.now() + timedelta(days=3)


def test_an_invitation_is_checked_as_it_is_made(acme: Acme) -> None:
    world = acme.world
    gus = world.user("gus@x.example", "Gus Globex")
    globex = world.organization("Globex", gus)
    with writing(world.database) as s:
        theirs = GroupRow(id=uuid.uuid4(), organization_id=globex, name="Theirs", created_at=world.clock.now())
        s.add(theirs)
        theirs_id = theirs.id
    acme.provider("corp")
    synced = acme.group("Synced", source="oidc:corp")
    team = acme.group("Team")
    lab = workspace(acme)
    unknown = uuid.uuid4()
    cases: list[tuple[dict[str, Any], str, list[Any]]] = [
        ({"groups": [theirs_id]}, "group.not_found", ["body", "groups", 0]),
        ({"groups": [team, unknown]}, "group.not_found", ["body", "groups", 1]),
        ({"groups": [team, team]}, "value.duplicate", ["body", "groups", 1]),
        ({"groups": [synced]}, "group.synced", ["body", "groups", 0]),
        ({"roles": [role(unknown)]}, "reference.not_found", ["body", "roles", 0, "role_id"]),
        ({"roles": [role(acme.viewer_role, unknown)]}, "reference.not_found", ["body", "roles", 0, "workspace_id"]),
        (
            {"roles": [role(acme.viewer_role, lab), role(acme.viewer_role, lab)]},
            "value.duplicate",
            ["body", "roles", 1],
        ),
    ]
    for more, code, path in cases:
        answer = problem(invite(acme, acme.alice, **more), 422, "validation_failed")
        assert (answer["errors"][0]["code"], answer["errors"][0]["path"]) == (code, path), more
    problem(invite(acme, acme.carol), 403, "forbidden")  # not an admin
    problem(invite(acme, acme.alice, "carol@x.example"), 409, "member.exists")
    problem(invite(acme, acme.alice, "CAROL@x.example"), 409, "member.exists")
    assert invitation_rows(world) == 0 and world.outbox.sent == []
    made(acme, acme.alice)
    problem(invite(acme, acme.bob, "DAVE@x.example"), 409, "invitation.pending")  # renew it with /link
    assert invitation_rows(world) == 1
    world.clock.advance(timedelta(days=7))  # ended: no longer pending
    made(acme, acme.bob)
    assert invitation_rows(world) == 2


def test_an_admin_cant_invite_with_more_than_they_hold(acme: Acme) -> None:
    """Bob's role lacks `booking.view_private`."""
    private = acme.group("Private", role=acme.private_role)
    lab = workspace(acme)
    problem(invite(acme, acme.bob, roles=[role(acme.private_role)]), 403, "forbidden")
    problem(invite(acme, acme.bob, roles=[role(acme.private_role, lab)]), 403, "forbidden")
    problem(invite(acme, acme.bob, groups=[private]), 403, "forbidden")
    assert invitation_rows(acme.world) == 0 and acme.world.outbox.sent == []
    made(acme, acme.bob, groups=[acme.group("Readers", role=acme.viewer_role)], roles=[role(acme.viewer_role, lab)])


def test_an_organizations_invitation_emails_are_limited(acme: Acme) -> None:
    world = acme.world
    for _ in range(100):
        assert world.state.throttle.allow_invitation(acme.id)
    problem(invite(acme, acme.alice), 429, "invitation.limit")
    assert invitation_rows(world) == 0 and world.outbox.sent == []
    gus = world.user("gus@x.example", "Gus Globex")
    globex = world.organization("Globex", gus)
    world.state.scheduler.bootstrap_owner(str(globex), str(gus.id))
    theirs = world.call(
        "POST",
        f"{APP}/organization/invitations",
        {"email": DAVE},
        session=world.sign_in(gus, globex),
        organization=globex,
    )
    assert theirs.status_code == 201, theirs.text  # Acme's limit isn't Globex's


# --- links, withdrawing -----------------------------------------------------------------------------------------------


def test_a_link_renews_an_invitation_and_makes_its_asker_the_inviter(acme: Acme) -> None:
    world = acme.world
    body = made(acme, acme.bob, roles=[role(acme.viewer_role)])
    old = emailed(world)
    world.clock.advance(timedelta(days=8))  # ended: a link renews it
    assert listed(acme, acme.alice)[0]["ended"] is True
    sent = len(world.outbox.sent)
    new = handed(acme, acme.alice, body["id"])
    assert len(world.outbox.sent) == sent  # nothing is emailed
    problem(inspect(world, old), 400, "invitation.invalid")  # the old code stopped
    assert inspect(world, new).json()["invited_by"] == "Alice Acme"
    [item] = listed(acme, acme.alice)
    assert (item["invited_by"], item["ended"]) == (str(acme.alice.id), False)
    assert when(item["ends_at"]) == world.clock.now() + timedelta(days=7)
    again = handed(acme, acme.alice, body["id"])
    problem(inspect(world, new), 400, "invitation.invalid")
    assert inspect(world, again).status_code == 200


def test_a_link_is_checked_as_the_admin_who_asks(acme: Acme) -> None:
    """Bob can't renew Alice's invitation giving what he lacks, and nothing changes."""
    world = acme.world
    by_role = made(acme, acme.alice, roles=[role(acme.private_role)])
    code = emailed(world)
    by_group = made(acme, acme.alice, "erin@x.example", groups=[acme.group("Private", role=acme.private_role)])
    for invitation in (by_role, by_group):
        problem(acme.call(acme.bob, "POST", f"/organization/invitations/{invitation['id']}/link"), 403, "forbidden")
    assert inspect(world, code).status_code == 200
    assert {item["invited_by"] for item in listed(acme, acme.alice)} == {str(acme.alice.id)}


def test_withdrawing_an_invitation(acme: Acme) -> None:
    world = acme.world
    body = made(acme, acme.alice)
    code = emailed(world)
    assert acme.call(acme.bob, "DELETE", f"/organization/invitations/{body['id']}").status_code == 204
    problem(inspect(world, code), 400, "invitation.invalid")
    assert listed(acme, acme.alice) == []
    problem(acme.call(acme.bob, "DELETE", f"/organization/invitations/{body['id']}"), 404, "invitation.not_found")
    problem(acme.call(acme.bob, "POST", f"/organization/invitations/{body['id']}/link"), 404, "invitation.not_found")


def test_owner_accepted_and_others_invitations_arent_the_admins(acme: Acme) -> None:
    world = acme.world
    ivan = world.user("ivan@x.example", "Ivan", instance_admin=True)
    gus = world.user("gus@x.example", "Gus Globex")
    globex = world.organization("Globex", gus)
    with writing(world.database) as s:
        owner, _ = invitations.create(
            s, organization_id=acme.id, email="olga@x.example", invited_by=ivan.id, owner=True, clock=world.clock
        )
        theirs, _ = invitations.create(s, organization_id=globex, email=DAVE, invited_by=gus.id, clock=world.clock)
        ids = [owner.id, theirs.id]
    erin = world.user("erin@x.example")
    taken = made(acme, acme.alice, "erin@x.example")
    accepted(world, "signed_in", erin.email, emailed(world, erin.email))
    ids.append(uuid.UUID(taken["id"]))
    assert listed(acme, acme.alice) == []
    for invitation in ids:
        for method, path in (("DELETE", ""), ("POST", "/link")):
            problem(
                acme.call(acme.alice, method, f"/organization/invitations/{invitation}{path}"),
                404,
                "invitation.not_found",
            )


# --- accepting --------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("how", HOWS)
def test_accepting_gives_the_groups_left_and_the_roles(acme: Acme, how: str) -> None:
    world = acme.world
    if how == "signed_in":
        world.user(DAVE, "Dave")
    team = acme.group("Team", role=acme.viewer_role)
    gone = acme.group("Gone")
    lab = workspace(acme)
    made(acme, acme.alice, groups=[team, gone], roles=[role(acme.private_role), role(acme.viewer_role, lab)])
    code = emailed(world)
    with writing(world.database) as s:
        s.execute(delete(GroupRow).where(GroupRow.id == gone))
    dave = accepted(world, how, DAVE, code)
    assert dave.id in acme.member_ids() and dave.email_verified_at is not None  # an emailed code verifies
    assert acme.members_of(team) == {dave.id}
    assert held(acme, dave) == {(acme.private_role, None), (acme.viewer_role, lab)}
    with world.state.scheduler.db.session(str(acme.id)) as s:
        actors = s.scalars(
            select(Event.actor).where(Event.subject_kind == "role_assignment", Event.type.endswith(".created"))
        ).all()
    assert actors[-2:] == [str(acme.alice.id)] * 2  # assigned as the inviter
    again = accept(world, how, DAVE, code)
    if how == "signed_in":
        problem(again, 409, "invitation.used")
    else:
        problem(again, 400, "invitation.invalid")


def test_an_assignment_held_already_is_fine(acme: Acme) -> None:
    world = acme.world
    dave = world.user(DAVE, "Dave")
    made(acme, acme.alice, roles=[role(acme.viewer_role)])
    code = emailed(world)
    with writing(world.database) as s:  # meanwhile a member, with the role
        s.add(MembershipRow(organization_id=acme.id, user_id=dave.id, joined_at=world.clock.now()))
    acme.assign(acme.viewer_role, "user", str(dave.id))
    accepted(world, "signed_in", DAVE, code)
    assert held(acme, dave) == {(acme.viewer_role, None)}


@pytest.mark.parametrize("how", HOWS)
def test_a_handed_code_joins_without_verifying_the_email(acme: Acme, how: str) -> None:
    """Its holder may not own the address."""
    world = acme.world
    if how == "signed_in":
        world.user(DAVE, "Dave", verified=False)
    code = handed(acme, acme.alice, made(acme, acme.alice)["id"])
    dave = accepted(world, how, DAVE, code)
    assert dave.id in acme.member_ids() and dave.email_verified_at is None


def lose_the_role(acme: Acme, team: uuid.UUID) -> None:
    [bobs] = [a.id for a in acme.assignments() if a.principal_id == str(acme.bob.id)]
    with acme.library(acme.alice) as ss:
        ss.role_assignments.delete(bobs)


def group_grew(acme: Acme, team: uuid.UUID) -> None:
    acme.assign(acme.private_role, "group", str(team))


def disabled(acme: Acme, team: uuid.UUID) -> None:
    with writing(acme.world.database) as s:
        s.execute(update(UserRow).where(UserRow.id == acme.bob.id).values(disabled_at=acme.world.clock.now()))


def removed(acme: Acme, team: uuid.UUID) -> None:
    with writing(acme.world.database) as s:
        s.execute(
            delete(MembershipRow).where(MembershipRow.organization_id == acme.id, MembershipRow.user_id == acme.bob.id)
        )


def deleted(acme: Acme, team: uuid.UUID) -> None:
    """The inviter's account deleted: its foreign key leaves the invitation without one."""
    with writing(acme.world.database) as s:
        s.execute(update(InvitationRow).values(invited_by=None))


@pytest.mark.parametrize("how", HOWS)
@pytest.mark.parametrize("change", [lose_the_role, group_grew, disabled, removed, deleted])
def test_an_invitation_its_inviter_cant_give_any_more_isnt_accepted(acme: Acme, how: str, change: Any) -> None:
    """Checked again as the inviter when it's accepted."""
    world = acme.world
    if how == "signed_in":
        world.user(DAVE, "Dave")
    team = acme.group("Team", role=acme.viewer_role)
    made(acme, acme.bob, groups=[team], roles=[role(acme.viewer_role)])
    code = emailed(world)
    change(acme, team)
    before = snapshot(acme)
    problem(accept(world, how, DAVE, code), 403, "invitation.not_allowed")
    assert snapshot(acme) == before
    assert inspect(world, code).status_code == 200  # the code wasn't used
    if how == "sign_up":
        assert user_by(world, DAVE) is None


def test_a_former_members_leftover_roles_go_before_they_join(acme: Acme) -> None:
    """Decision 17: assignments left by a removal that stopped half way don't come back with the next join."""
    world = acme.world
    erin = world.user("erin@x.example", "Erin")
    with writing(world.database) as s:
        s.add(MembershipRow(organization_id=acme.id, user_id=erin.id, joined_at=world.clock.now()))
    acme.assign(acme.private_role, "user", str(erin.id))
    with writing(world.database) as s:
        s.execute(
            delete(MembershipRow).where(MembershipRow.organization_id == acme.id, MembershipRow.user_id == erin.id)
        )
    made(acme, acme.alice, erin.email, roles=[role(acme.viewer_role)])
    accepted(world, "signed_in", erin.email, emailed(world, erin.email))
    assert held(acme, erin) == {(acme.viewer_role, None)}


# --- owner invitations (decision 20) ----------------------------------------------------------------------------------


def initech(world: World) -> uuid.UUID:
    """An organization without members, as an instance admin makes one for an owner who has no account yet."""
    organization_id = uuid.uuid4()
    with writing(world.database) as s:
        s.add(OrganizationRow(id=organization_id, name="Initech", created_at=world.clock.now()))
    return organization_id


def owner_invitation(world: World, organization_id: uuid.UUID, inviter: UserRow) -> str:
    with writing(world.database) as s:
        _, code = invitations.create(
            s,
            organization_id=organization_id,
            email="olga@x.example",
            invited_by=inviter.id,
            owner=True,
            clock=world.clock,
        )
    return world.secrets.secret(code)


@pytest.mark.parametrize("how", HOWS)
def test_an_owner_invitation_makes_its_acceptor_the_owner(world: World, how: str) -> None:
    ivan = world.user("ivan@x.example", "Ivan", instance_admin=True)
    organization = initech(world)
    if how == "signed_in":
        world.user("olga@x.example", "Olga")
    olga = accepted(world, how, "olga@x.example", owner_invitation(world, organization, ivan))
    assert str(olga.id) in world.state.scheduler.principals(str(organization), "tenant.admin").users
    with reading(world.database) as s:
        assert s.get(MembershipRow, (organization, olga.id)) is not None
        assert s.get(MembershipRow, (organization, ivan.id)) is None  # the instance admin needn't be a member


@pytest.mark.parametrize("how", HOWS)
@pytest.mark.parametrize("change", ["demoted", "disabled"])
def test_an_owner_invitation_needs_its_inviter_still_an_instance_admin(world: World, how: str, change: str) -> None:
    ivan = world.user("ivan@x.example", "Ivan", instance_admin=True)
    organization = initech(world)
    if how == "signed_in":
        world.user("olga@x.example", "Olga")
    code = owner_invitation(world, organization, ivan)
    values = {"instance_admin": False} if change == "demoted" else {"disabled_at": world.clock.now()}
    with writing(world.database) as s:
        s.execute(update(UserRow).where(UserRow.id == ivan.id).values(**values))
    problem(accept(world, how, "olga@x.example", code), 403, "invitation.not_allowed")
    assert world.state.scheduler.principals(str(organization), "tenant.admin").users == frozenset()
    with reading(world.database) as s:
        assert s.scalars(select(MembershipRow).where(MembershipRow.organization_id == organization)).all() == []
    assert inspect(world, code).status_code == 200
