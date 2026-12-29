"""The instance admin's API (M7 spec §6.5): the installation's
settings, its organizations (their owners and auto-join domains), its users (flags, reset links, second factors,
deletion), auto-join on a sign-up's first verification, and the limit on open sign-ups."""

import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import delete, func, select

from open_scheduler.storage.models import RoleAssignment
from open_scheduler_app.codes import find, issue
from open_scheduler_app.org_settings import OrganizationSettings
from open_scheduler_app.storage import (
    ApiTokenRow,
    GroupMemberRow,
    GroupRow,
    MembershipRow,
    OneTimeCodeRow,
    OrganizationRow,
    RecoveryCodeRow,
    SessionRow,
    UserRow,
    reading,
    writing,
)
from open_scheduler_app.tokens import create_token

from ..helpers import LOCAL, PASSWORD
from .conftest import World, problem

APP = "/api/app/v1"
HOUR = timedelta(hours=1)


@dataclass
class Inst:
    world: World
    ivan: UserRow  # the instance admin, a member of nothing
    alice: UserRow  # Acme's owner
    bob: UserRow  # Acme's member
    acme: uuid.UUID

    def call(self, method: str, path: str, body: Any = None, *, user: UserRow | None = None) -> Any:
        who = user or self.ivan
        session = self.world.sessions.get(who.id) or self.world.sign_in(who)
        return self.world.call(method, APP + path, body, session=session)

    def ok(self, method: str, path: str, body: Any = None, status: int = 200) -> Any:
        response = self.call(method, path, body)
        assert response.status_code == status, response.text
        return response.json() if response.content else None

    def principals(self, organization: uuid.UUID) -> frozenset[str]:
        return self.world.state.scheduler.principals(str(organization), "tenant.admin").users

    def member_ids(self, organization: uuid.UUID) -> set[uuid.UUID]:
        with reading(self.world.database) as s:
            found = s.scalars(select(MembershipRow.user_id).where(MembershipRow.organization_id == organization))
            return set(found)

    def assignments_of(self, organization: uuid.UUID, user: UserRow) -> int:
        with self.world.state.scheduler.db.session(str(organization)) as s:
            found = s.scalars(select(RoleAssignment).where(RoleAssignment.principal_id == str(user.id)))
            return len(found.all())


@pytest.fixture
def inst(world: World) -> Inst:
    ivan = world.user("ivan@x.example", "Ivan Admin", instance_admin=True)
    alice = world.user("alice@x.example", "Alice Acme")
    bob = world.user("bob@x.example", "Bob Acme")
    acme = world.organization("Acme", alice)
    world.state.scheduler.bootstrap_owner(str(acme), str(alice.id))
    with writing(world.database) as s:
        s.add(MembershipRow(organization_id=acme, user_id=bob.id, joined_at=world.clock.now()))
    return Inst(world, ivan, alice, bob, acme)


def user_by(world: World, email: str) -> UserRow | None:
    with reading(world.database) as s:
        return s.scalar(select(UserRow).where(func.lower(UserRow.email) == email.lower()))


def code_in(world: World, link: str, page: str) -> str:
    assert link.startswith(f"{LOCAL}/{page}#code="), link
    return world.secrets.secret(link.split("#code=", 1)[1])


def mailed(world: World, kind: str, email: str) -> list[Any]:
    return [m for m in world.outbox.sent if m.kind == kind and m.to.lower() == email.lower()]


def sign_up(world: World, email: str, *, address: str = "192.0.2.7", **more: Any) -> Any:
    body = {"email": email, "password": PASSWORD, "name": "Someone", **more}
    return world.call("POST", f"{APP}/auth/sign-up", body, address=address)


def open_sign_up(inst: Inst) -> None:
    inst.ok("PATCH", "/instance", {"sign_up": "open"})


# --- who may ---------------------------------------------------------------------------------------------------------

PROVIDER = {"slug": "corp", "name": "Corp", "issuer": "https://id.example.test", "client_id": "app"}
SOME_PROVIDER = "00000000-0000-4000-8000-000000000001"
ROUTES: list[tuple[str, str, Any]] = [
    ("GET", "/instance", None),
    ("PATCH", "/instance", {"instance_name": "Ours"}),
    ("GET", "/instance/organizations", None),
    ("POST", "/instance/organizations", {"name": "Initech", "owner": {"email": "olga@x.example"}}),
    ("PATCH", "/instance/organizations/{org}", {"name": "Acme 2"}),
    ("POST", "/instance/organizations/{org}/owner", {"email": "olga@x.example"}),
    ("GET", "/instance/users", None),
    ("PATCH", "/instance/users/{user}", {"email_verified": True}),
    ("POST", "/instance/users/{user}/reset-link", None),
    ("DELETE", "/instance/users/{user}/second-factor", None),
    ("DELETE", "/instance/users/{user}", None),
    ("GET", "/instance/smtp", None),
    ("PUT", "/instance/smtp", {"host": "localhost", "security": "none", "from": "s@x.example"}),
    ("DELETE", "/instance/smtp", None),
    ("POST", "/instance/smtp/test", None),
    ("GET", "/instance/ai", None),
    ("PUT", "/instance/ai", {"provider": "anthropic", "model": "claude-opus-5-5"}),
    ("DELETE", "/instance/ai", None),
    ("POST", "/instance/ai/test", None),
    ("GET", "/instance/ai/usage", None),
    ("GET", "/instance/ai/models", None),
    ("GET", "/instance/oidc-providers", None),
    ("POST", "/instance/oidc-providers", PROVIDER),
    ("PATCH", f"/instance/oidc-providers/{SOME_PROVIDER}", {"name": "Corp SSO"}),
    ("DELETE", f"/instance/oidc-providers/{SOME_PROVIDER}", None),
]
WRITES = [route for route in ROUTES if route[0] != "GET"]


def filled(inst: Inst, path: str, *, org: Any = None, user: Any = None) -> str:
    return path.format(org=org or inst.acme, user=user or inst.bob.id)


@pytest.mark.parametrize(("method", "path", "body"), ROUTES)
def test_only_an_instance_admin_reaches_it(inst: Inst, method: str, path: str, body: Any) -> None:
    problem(inst.call(method, filled(inst, path), body, user=inst.alice), 403, "instance.admin_required")
    assert user_by(inst.world, "bob@x.example") is not None


def test_a_token_reaches_none_of_them(inst: Inst) -> None:
    world = inst.world
    with writing(world.database) as s:
        s.add(MembershipRow(organization_id=inst.acme, user_id=inst.ivan.id, joined_at=world.clock.now()))
        s.flush()
        made = create_token(
            s,
            user_id=inst.ivan.id,
            organization_id=inst.acme,
            name="CI",
            read_only=False,
            ends_at=None,
            settings=OrganizationSettings(),
            clock=world.clock,
        )
    token = world.secrets.secret(made.token)
    for method, path, body in ROUTES:
        response = world.call(method, APP + filled(inst, path), body, headers={"Authorization": f"Bearer {token}"})
        problem(response, 403, "token.session_required")


def test_writes_need_a_recent_confirmation(inst: Inst) -> None:
    inst.ok("GET", "/instance")
    inst.world.clock.advance(timedelta(minutes=11))
    for method, path, body in WRITES:
        problem(inst.call(method, filled(inst, path), body), 403, "reauth.required")
    for method, path, body in ROUTES:
        if method == "GET":
            assert inst.call(method, filled(inst, path), body).status_code == 200


def test_unknown_ids_are_not_found(inst: Inst) -> None:
    for method, path, body in ROUTES:
        if "{org}" in path:
            problem(inst.call(method, filled(inst, path, org=uuid.uuid4()), body), 404, "organization.not_found")
        if "{user}" in path:
            problem(inst.call(method, filled(inst, path, user=uuid.uuid4()), body), 404, "user.not_found")


# --- the installation -------------------------------------------------------------------------------------------------


def test_the_installations_settings(inst: Inst) -> None:
    world = inst.world
    assert inst.ok("GET", "/instance") == {
        "instance_name": "Open Scheduler",
        "sign_up": "closed",
        "organization_creation": "instance_admins",
    }
    problem(sign_up(world, "new@x.example"), 403, "sign_up.closed")
    bobs = world.sign_in(inst.bob)
    problem(
        world.call("POST", f"{APP}/organizations", {"name": "Bob's"}, session=bobs),
        403,
        "organization.creation_refused",
    )
    changed = inst.ok(
        "PATCH", "/instance", {"instance_name": "  Ours  ", "sign_up": "open", "organization_creation": "everyone"}
    )
    assert changed == {"instance_name": "Ours", "sign_up": "open", "organization_creation": "everyone"}
    assert sign_up(world, "new@x.example").status_code == 202
    assert world.call("POST", f"{APP}/organizations", {"name": "Bob's"}, session=bobs).status_code == 201
    status = world.call("GET", f"{APP}/status").json()
    assert (status["instance_name"], status["sign_up"]) == ("Ours", True)
    assert inst.ok("PATCH", "/instance", {"sign_up": "closed"})["instance_name"] == "Ours"  # left out: kept
    answer = problem(inst.call("PATCH", "/instance", {"instance_name": "  "}), 422, "validation_failed")
    assert (answer["errors"][0]["code"], answer["errors"][0]["path"]) == ("name.invalid", ["body", "instance_name"])
    problem(inst.call("PATCH", "/instance", {"sign_up": "maybe"}), 422, "validation_failed")
    problem(inst.call("PATCH", "/instance", {"sign_up": None}), 422, "validation_failed")


# --- organizations ----------------------------------------------------------------------------------------------------


def organizations(world: World) -> int:
    with reading(world.database) as s:
        return s.scalar(select(func.count()).select_from(OrganizationRow)) or 0


def test_an_organization_for_an_existing_user(inst: Inst) -> None:
    made = inst.ok(
        "POST", "/instance/organizations", {"name": " Initech ", "owner": {"user_id": str(inst.bob.id)}}, 201
    )
    assert set(made) == {"id", "name", "members", "auto_join_domains", "created_at"}
    assert (made["name"], made["members"], made["auto_join_domains"]) == ("Initech", 1, [])
    initech = uuid.UUID(made["id"])
    assert str(inst.bob.id) in inst.principals(initech) and inst.member_ids(initech) == {inst.bob.id}
    assert inst.world.outbox.sent == []


def test_an_organization_for_an_email(inst: Inst) -> None:
    world = inst.world
    made = inst.ok("POST", "/instance/organizations", {"name": "Initech", "owner": {"email": "olga@x.example"}}, 201)
    assert made["members"] == 0
    code = code_in(world, made["link"], "invitation")
    [mail] = mailed(world, "invitation", "olga@x.example")
    assert mail.values["link"] == made["link"] and mail.values["organization"] == "Initech"
    body = {"email": "olga@x.example", "password": PASSWORD, "name": "Olga", "invitation": code}
    assert world.call("POST", f"{APP}/auth/sign-up", body).status_code == 200
    olga = user_by(world, "olga@x.example")
    assert olga is not None and olga.email_verified_at is None  # the admin saw the code: it verifies nothing
    initech = uuid.UUID(made["id"])
    assert str(olga.id) in inst.principals(initech) and inst.member_ids(initech) == {olga.id}


def test_an_owner_invitation_signed_up_with_a_taken_address_leaves_no_owner(inst: Inst) -> None:
    """Signing up with an owner invitation to an address that has an account is 409 `email.taken`, and
    leaves the library no owner for an id that is no account."""
    world = inst.world
    made = inst.ok("POST", "/instance/organizations", {"name": "Initech", "owner": {"email": "bob@x.example"}}, 201)
    code = code_in(world, made["link"], "invitation")
    body = {"email": "bob@x.example", "password": PASSWORD, "name": "Bob", "invitation": code}
    for _ in range(2):
        problem(world.call("POST", f"{APP}/auth/sign-up", body), 409, "email.taken")
    assert inst.principals(uuid.UUID(made["id"])) == frozenset()


def test_an_organization_is_checked_as_it_is_made(inst: Inst) -> None:
    world = inst.world
    before = organizations(world)
    answer = problem(
        inst.call("POST", "/instance/organizations", {"name": " ", "owner": {"user_id": str(inst.bob.id)}}),
        422,
        "validation_failed",
    )
    assert (answer["errors"][0]["code"], answer["errors"][0]["path"]) == ("name.invalid", ["body", "name"])
    answer = problem(
        inst.call("POST", "/instance/organizations", {"name": "Initech", "owner": {"user_id": str(uuid.uuid4())}}),
        422,
        "validation_failed",
    )
    assert (answer["errors"][0]["code"], answer["errors"][0]["path"]) == (
        "user.not_found",
        ["body", "owner", "user_id"],
    )
    for owner in ({}, {"user_id": str(inst.bob.id), "email": "olga@x.example"}, {"email": "not an address"}):
        problem(
            inst.call("POST", "/instance/organizations", {"name": "Initech", "owner": owner}), 422, "validation_failed"
        )
    assert organizations(world) == before and world.outbox.sent == []


def test_listing_organizations(inst: Inst) -> None:
    world = inst.world
    initech = inst.ok(
        "POST", "/instance/organizations", {"name": "Initech", "owner": {"user_id": str(inst.bob.id)}}, 201
    )
    items = inst.ok("GET", "/instance/organizations")["items"]
    assert [item["id"] for item in items] == sorted([str(inst.acme), initech["id"]])
    acme = next(item for item in items if item["id"] == str(inst.acme))
    assert (acme["name"], acme["members"]) == ("Acme", 2)
    assert [item["name"] for item in inst.ok("GET", "/instance/organizations?q=ACM")["items"]] == ["Acme"]
    assert inst.ok("GET", "/instance/organizations?q=%25")["items"] == []
    first = inst.ok("GET", "/instance/organizations?limit=1")
    second = inst.ok("GET", f"/instance/organizations?limit=1&cursor={first['next_cursor']}")
    assert [first["items"][0]["id"], second["items"][0]["id"]] == [item["id"] for item in items]
    assert second["next_cursor"] is None
    problem(inst.call("GET", "/instance/organizations?cursor=nonsense"), 422, "cursor.invalid")
    assert world.outbox.sent == []


def test_renaming_an_organization_and_its_auto_join_domains(inst: Inst) -> None:
    path = f"/instance/organizations/{inst.acme}"
    assert inst.ok("PATCH", path, {"name": " Acme Inc "})["name"] == "Acme Inc"
    domains = ["Acme.Example", "bücher.example", "xn--bcher-kva.example"]
    assert inst.ok("PATCH", path, {"auto_join_domains": domains})["auto_join_domains"] == [
        "acme.example",
        "xn--bcher-kva.example",
    ]
    for bad in ("bad_domain.example", "com", "https://acme.example"):
        answer = problem(inst.call("PATCH", path, {"auto_join_domains": ["ok.example", bad]}), 422, "validation_failed")
        assert (answer["errors"][0]["code"], answer["errors"][0]["path"]) == (
            "domain.invalid",
            ["body", "auto_join_domains", 1],
        )
    many = [f"d{n}.example" for n in range(51)]
    problem(inst.call("PATCH", path, {"auto_join_domains": many}), 422, "validation_failed")
    assert inst.ok("PATCH", path, {"auto_join_domains": many[:50]})["auto_join_domains"] == many[:50]
    kept = inst.ok("PATCH", path, {"name": "Acme"})
    assert (kept["name"], kept["auto_join_domains"]) == ("Acme", many[:50])
    assert inst.ok("PATCH", path, {"auto_join_domains": []})["auto_join_domains"] == []


def test_giving_an_organization_an_owner_again(inst: Inst) -> None:
    """How an instance admin gives an organization whose admins are gone its admin back."""
    world = inst.world
    with world.state.scheduler.db.session(str(inst.acme)) as s:
        s.execute(delete(RoleAssignment).where(RoleAssignment.principal_id == str(inst.alice.id)))
        s.commit()
    assert inst.principals(inst.acme) == frozenset()
    carol = world.user("carol@x.example", "Carol")
    path = f"/instance/organizations/{inst.acme}/owner"
    assert inst.ok("POST", path, {"user_id": str(carol.id)}) == {}
    assert str(carol.id) in inst.principals(inst.acme) and carol.id in inst.member_ids(inst.acme)
    first = code_in(world, inst.ok("POST", path, {"email": "olga@x.example"})["link"], "invitation")
    second = code_in(world, inst.ok("POST", path, {"email": "olga@x.example"})["link"], "invitation")
    problem(world.call("POST", f"{APP}/invitations/inspect", {"code": first}), 400, "invitation.invalid")
    body = {"email": "olga@x.example", "password": PASSWORD, "name": "Olga", "invitation": second}
    assert world.call("POST", f"{APP}/auth/sign-up", body).status_code == 200
    olga = user_by(world, "olga@x.example")
    assert olga is not None and str(olga.id) in inst.principals(inst.acme)
    answer = problem(inst.call("POST", path, {"user_id": str(uuid.uuid4())}), 422, "validation_failed")
    assert answer["errors"][0]["path"] == ["body", "user_id"]


# --- users ------------------------------------------------------------------------------------------------------------


def test_listing_users(inst: Inst) -> None:
    items = inst.ok("GET", "/instance/users")["items"]
    assert [item["id"] for item in items] == [str(user.id) for user in (inst.alice, inst.bob, inst.ivan)]  # by name
    bob = next(item for item in items if item["id"] == str(inst.bob.id))
    assert set(bob) == {
        "id",
        "email",
        "display_name",
        "email_verified",
        "instance_admin",
        "disabled",
        "totp",
        "organizations",
        "created_at",
        "last_sign_in_at",
    }
    assert bob["organizations"] == [{"id": str(inst.acme), "name": "Acme"}]
    assert (bob["email"], bob["instance_admin"], bob["disabled"], bob["totp"]) == ("bob@x.example", False, False, False)
    assert [item["id"] for item in inst.ok("GET", "/instance/users?q=BOB")["items"]] == [str(inst.bob.id)]
    assert len(inst.ok("GET", "/instance/users?q=x.example")["items"]) == 3
    first = inst.ok("GET", "/instance/users?limit=2")
    rest = inst.ok("GET", f"/instance/users?limit=2&cursor={first['next_cursor']}")
    assert [item["id"] for item in first["items"] + rest["items"]] == [item["id"] for item in items]
    problem(inst.call("GET", "/instance/users?cursor=nonsense"), 422, "cursor.invalid")


def test_the_last_instance_admin(inst: Inst) -> None:
    path = f"/instance/users/{inst.ivan.id}"
    for body in ({"instance_admin": False}, {"disabled": True}):
        problem(inst.call("PATCH", path, body), 409, "instance.last_admin")
    problem(inst.call("DELETE", path), 409, "instance.last_admin")
    assert inst.ok("PATCH", f"/instance/users/{inst.bob.id}", {"instance_admin": True})["instance_admin"] is True
    assert inst.ok("PATCH", path, {"instance_admin": False})["instance_admin"] is False
    problem(inst.call("GET", "/instance"), 403, "instance.admin_required")


def test_disabling_a_user(inst: Inst) -> None:
    world = inst.world
    bobs = world.sign_in(inst.bob, inst.acme)
    with writing(world.database) as s:
        made = create_token(
            s,
            user_id=inst.bob.id,
            organization_id=inst.acme,
            name="CI",
            read_only=False,
            ends_at=None,
            settings=OrganizationSettings(),
            clock=world.clock,
        )
        changing = issue(
            s, "change_email", user_id=inst.bob.id, data={"email": "b@x.example"}, lifetime=HOUR, clock=world.clock
        )
        pending = issue(s, "second_factor", user_id=inst.bob.id, lifetime=HOUR, clock=world.clock)
    token = world.secrets.secret(made.token)
    assert inst.ok("PATCH", f"/instance/users/{inst.bob.id}", {"disabled": True})["disabled"] is True
    problem(world.call("GET", f"{APP}/session", session=bobs), 401, "auth.required")
    problem(world.call("GET", f"{APP}/me", headers={"Authorization": f"Bearer {token}"}), 401, "token.invalid")
    with reading(world.database) as s:
        assert find(s, "change_email", changing, clock=world.clock) is None
        assert find(s, "second_factor", pending, clock=world.clock) is None
    problem(world.login("bob@x.example"), 401, "auth.invalid")
    assert inst.ok("PATCH", f"/instance/users/{inst.bob.id}", {"disabled": False})["disabled"] is False
    assert world.login("bob@x.example").status_code == 200
    world.client.cookies.clear()
    again = world.call("GET", f"{APP}/me", headers={"Authorization": f"Bearer {token}"})
    problem(again, 401, "token.invalid")  # enabling again brings no token back


def test_email_verified_is_set_and_cleared(inst: Inst) -> None:
    erin = inst.world.user("erin@x.example", verified=False)
    path = f"/instance/users/{erin.id}"
    assert inst.ok("PATCH", path, {"email_verified": True})["email_verified"] is True
    assert inst.ok("PATCH", path, {"email_verified": False})["email_verified"] is False


def test_a_reset_link(inst: Inst) -> None:
    world = inst.world
    world.totp_for(inst.bob)
    linked = inst.ok("POST", f"/instance/users/{inst.bob.id}/reset-link")
    assert set(linked) == {"link"} and world.outbox.sent == []
    code = code_in(world, linked["link"], "reset-password")
    reset = {"code": code, "password": "a brand new passphrase"}
    problem(world.call("POST", f"{APP}/auth/reset-password", reset), 403, "second_factor.required")
    done = world.call("POST", f"{APP}/auth/reset-password", {**reset, "totp_code": world.next_code(inst.bob)})
    assert done.status_code == 200, done.text
    problem(world.call("POST", f"{APP}/auth/reset-password", reset), 400, "code.invalid")  # once
    erin = world.user("erin@x.example", verified=False)
    erins = code_in(world, inst.ok("POST", f"/instance/users/{erin.id}/reset-link")["link"], "reset-password")
    assert world.call("POST", f"{APP}/auth/reset-password", {**reset, "code": erins}).status_code == 200
    stored = user_by(world, "erin@x.example")
    assert stored is not None and stored.email_verified_at is None  # a reset verifies nothing
    inst.ok("PATCH", f"/instance/users/{erin.id}", {"disabled": True})
    problem(inst.call("POST", f"/instance/users/{erin.id}/reset-link"), 409, "user.disabled")


def test_removing_a_second_factor(inst: Inst) -> None:
    world = inst.world
    world.totp_for(inst.bob)
    bobs = world.sessions[inst.bob.id]
    assert inst.call("DELETE", f"/instance/users/{inst.bob.id}/second-factor").status_code == 204
    problem(world.call("GET", f"{APP}/session", session=bobs), 401, "auth.required")
    assert len(mailed(world, "second_factor_removed", "bob@x.example")) == 1
    bob = next(item for item in inst.ok("GET", "/instance/users")["items"] if item["id"] == str(inst.bob.id))
    assert bob["totp"] is False
    assert inst.call("DELETE", f"/instance/users/{inst.bob.id}/second-factor").status_code == 204
    assert len(mailed(world, "second_factor_removed", "bob@x.example")) == 1  # nothing was on: no notice


def book_for(world: World, session: Any, organization: uuid.UUID, user: UserRow) -> str:
    def made(path: str, body: dict[str, Any]) -> str:
        response = world.call("POST", f"/api/v1{path}", body, session=session, organization=organization)
        assert response.status_code == 201, response.text
        return response.json()["id"]

    workspace = made("/workspaces", {"name": "Lab"})
    kind = made("/resource-types", {"name": "Device"})
    resource = made("/resources", {"resource_type_id": kind, "name": "Microscope"})
    made(f"/workspaces/{workspace}/nodes", {"resource_id": resource})
    booking_type = made("/booking-types", {"workspace_id": workspace, "name": "Use"})
    body = {
        "booking_type_id": booking_type,
        "start": "2026-12-08T09:00:00Z",
        "end": "2026-12-08T10:00:00Z",
        "resources": [{"resource_id": resource}],
        "booked_for": str(user.id),
    }
    return made("/bookings", body)


def test_deleting_a_user(inst: Inst) -> None:
    world = inst.world
    gus = world.user("gus@x.example", "Gus")
    globex = world.organization("Globex", gus)
    world.state.scheduler.bootstrap_owner(str(globex), str(gus.id))
    for organization in (inst.acme, globex):
        with writing(world.database) as s:
            if organization == globex:
                s.add(MembershipRow(organization_id=globex, user_id=inst.bob.id, joined_at=world.clock.now()))
            group = GroupRow(id=uuid.uuid4(), organization_id=organization, name="Team", created_at=world.clock.now())
            s.add(group)
            s.flush()
            s.add(GroupMemberRow(group_id=group.id, user_id=inst.bob.id))
        world.state.scheduler.bootstrap_owner(str(organization), str(inst.bob.id))  # a role in each
        assert inst.assignments_of(organization, inst.bob) == 1
    alices = world.sign_in(inst.alice, inst.acme)
    booking = book_for(world, alices, inst.acme, inst.bob)
    world.totp_for(inst.bob)  # recovery codes, a session
    with writing(world.database) as s:
        create_token(
            s,
            user_id=inst.bob.id,
            organization_id=inst.acme,
            name="CI",
            read_only=False,
            ends_at=None,
            settings=OrganizationSettings(),
            clock=world.clock,
        )
        issue(s, "verify_email", user_id=inst.bob.id, email="bob@x.example", lifetime=HOUR, clock=world.clock)
    assert inst.call("DELETE", f"/instance/users/{inst.bob.id}").status_code == 204
    with reading(world.database) as s:
        for table, column in (
            (UserRow, UserRow.id),
            (MembershipRow, MembershipRow.user_id),
            (GroupMemberRow, GroupMemberRow.user_id),
            (SessionRow, SessionRow.user_id),
            (ApiTokenRow, ApiTokenRow.user_id),
            (RecoveryCodeRow, RecoveryCodeRow.user_id),
            (OneTimeCodeRow, OneTimeCodeRow.user_id),
        ):
            assert s.scalar(select(func.count()).select_from(table).where(column == inst.bob.id)) == 0, table
    assert inst.assignments_of(inst.acme, inst.bob) == inst.assignments_of(globex, inst.bob) == 0
    kept = world.call("GET", f"/api/v1/bookings/{booking}", session=alices, organization=inst.acme)
    assert kept.status_code == 200 and kept.json()["booked_for"] == str(inst.bob.id)  # bookings keep the id
    problem(inst.call("DELETE", f"/instance/users/{inst.bob.id}"), 404, "user.not_found")


def test_deleting_an_organizations_last_admin_is_refused(inst: Inst) -> None:
    answer = problem(inst.call("DELETE", f"/instance/users/{inst.alice.id}"), 409, "member.last_admin")
    assert answer["params"] == {"organization_id": str(inst.acme)}
    assert user_by(inst.world, "alice@x.example") is not None
    assert inst.assignments_of(inst.acme, inst.alice) == 1  # nothing purged
    inst.world.state.scheduler.bootstrap_owner(str(inst.acme), str(inst.bob.id))
    assert inst.call("DELETE", f"/instance/users/{inst.alice.id}").status_code == 204
    assert inst.assignments_of(inst.acme, inst.alice) == 0


# --- auto-join (decision 22) ------------------------------------------------------------------------------------------


def claimed(inst: Inst) -> uuid.UUID:
    """Acme claims acme.example, with a default group, Team; sign-up is open."""
    world = inst.world
    with writing(world.database) as s:
        team = GroupRow(id=uuid.uuid4(), organization_id=inst.acme, name="Team", created_at=world.clock.now())
        s.add(team)
        team_id = team.id
    alices = world.sign_in(inst.alice, inst.acme)
    patched = world.call(
        "PATCH", f"{APP}/organization", {"default_groups": [str(team_id)]}, session=alices, organization=inst.acme
    )
    assert patched.status_code == 200, patched.text
    inst.ok("PATCH", f"/instance/organizations/{inst.acme}", {"auto_join_domains": ["acme.example"]})
    open_sign_up(inst)
    return team_id


def verified(world: World, email: str, user: UserRow | None = None) -> None:
    """Open the last verification link sent to `email`, signed in as `user` (none: no session)."""
    [mail, *_] = reversed(mailed(world, "verify_email", email))
    code = code_in(world, mail.values["link"], "verify-email")
    session = world.sign_in(user) if user is not None else None
    answer = world.call("POST", f"{APP}/auth/verify-email", {"code": code}, session=session)
    assert answer.status_code == 200, answer.text


def groups_of(world: World, user: UserRow) -> set[uuid.UUID]:
    with reading(world.database) as s:
        return set(s.scalars(select(GroupMemberRow.group_id).where(GroupMemberRow.user_id == user.id)))


def test_a_sign_up_at_a_claimed_domain_joins_when_verified(inst: Inst) -> None:
    world = inst.world
    team = claimed(inst)
    assert sign_up(world, "dave@Acme.Example").status_code == 202
    dave = user_by(world, "dave@acme.example")
    assert dave is not None and dave.id not in inst.member_ids(inst.acme)  # not before it's verified
    verified(world, "dave@acme.example", dave)
    assert dave.id in inst.member_ids(inst.acme) and groups_of(world, dave) == {team}
    assert inst.principals(inst.acme) == frozenset({str(inst.alice.id)})  # a member, not an admin


def test_a_resent_code_joins_too(inst: Inst) -> None:
    world = inst.world
    claimed(inst)
    assert sign_up(world, "dave@acme.example").status_code == 202
    dave = user_by(world, "dave@acme.example")
    assert dave is not None
    resent = world.call("POST", f"{APP}/me/verify-email", session=world.sign_in(dave))
    assert resent.status_code == 202, resent.text
    verified(world, "dave@acme.example", dave)
    assert dave.id in inst.member_ids(inst.acme)


def test_only_the_accounts_holder_verifying_lets_it_join(inst: Inst) -> None:
    """Mallory signs up with an address at a claimed domain that isn't hers, and its owner opens the link.
    That lets nobody in: at a claimed domain the verification needs the account's own session, and a refused code
    stays usable. The holder, signed in, finishes with it."""
    world = inst.world
    claimed(inst)
    assert sign_up(world, "victim@acme.example").status_code == 202
    account = user_by(world, "victim@acme.example")
    assert account is not None
    [mail] = mailed(world, "verify_email", "victim@acme.example")
    code = code_in(world, mail.values["link"], "verify-email")
    for session in (None, world.sign_in(inst.bob)):  # no session, then someone else's
        answer = world.call("POST", f"{APP}/auth/verify-email", {"code": code}, session=session)
        problem(answer, 403, "verification.sign_in_required")
    stored = user_by(world, "victim@acme.example")
    assert stored is not None and stored.email_verified_at is None
    assert account.id not in inst.member_ids(inst.acme)
    mine = world.call("POST", f"{APP}/auth/verify-email", {"code": code}, session=world.sign_in(account))
    assert mine.status_code == 200, mine.text
    assert account.id in inst.member_ids(inst.acme)


def test_a_verification_without_the_holder_verifies_nothing(inst: Inst) -> None:
    """Claimed or not, a click without the account's session verifies nothing (whoever signed up may not be the
    address's owner); a domain claimed meanwhile is joined once the holder verifies."""
    world = inst.world
    open_sign_up(inst)
    assert sign_up(world, "dave@acme.example").status_code == 202  # nothing claims acme.example yet
    dave = user_by(world, "dave@acme.example")
    assert dave is not None
    [mail] = mailed(world, "verify_email", "dave@acme.example")
    code = code_in(world, mail.values["link"], "verify-email")
    problem(world.call("POST", f"{APP}/auth/verify-email", {"code": code}), 403, "verification.sign_in_required")
    stored = user_by(world, "dave@acme.example")
    assert stored is not None and stored.email_verified_at is None
    claimed(inst)
    verified(world, "dave@acme.example", dave)
    assert dave.id in inst.member_ids(inst.acme)


def test_auto_join_forgets_what_a_removal_left(inst: Inst) -> None:
    """A role a half-finished removal left goes before the account joins, as on every other way in."""
    world = inst.world
    claimed(inst)
    assert sign_up(world, "dave@acme.example").status_code == 202
    dave = user_by(world, "dave@acme.example")
    assert dave is not None
    world.state.scheduler.bootstrap_owner(str(inst.acme), str(dave.id))  # a role, no membership
    verified(world, "dave@acme.example", dave)
    assert dave.id in inst.member_ids(inst.acme) and str(dave.id) not in inst.principals(inst.acme)


def test_what_doesnt_auto_join(inst: Inst) -> None:
    world = inst.world
    claimed(inst)
    # an existing account changing its email to the domain
    erin = world.user("erin@other.example", "Erin")
    asked = world.call("PATCH", f"{APP}/me", {"email": "erin@acme.example"}, session=world.sign_in(erin))
    assert asked.status_code == 200, asked.text
    [mail] = mailed(world, "change_email", "erin@acme.example")
    changed = world.call(
        "POST",
        f"{APP}/auth/verify-email",
        {"code": code_in(world, mail.values["link"], "verify-email")},
        session=world.sign_in(erin),
    )
    assert changed.status_code == 200, changed.text
    # an instance admin setting `email_verified`
    frank = world.user("frank@acme.example", "Frank", verified=False)
    inst.ok("PATCH", f"/instance/users/{frank.id}", {"email_verified": True})
    # accepting an invitation, which verifies the address
    gus = world.user("gus@x.example", "Gus")
    globex = world.organization("Globex", gus)
    world.state.scheduler.bootstrap_owner(str(globex), str(gus.id))
    gina = world.user("gina@acme.example", "Gina", verified=False)
    invited = world.call(
        "POST",
        f"{APP}/organization/invitations",
        {"email": "gina@acme.example"},
        session=world.sign_in(gus, globex),
        organization=globex,
    )
    assert invited.status_code == 201, invited.text
    [mail] = mailed(world, "invitation", "gina@acme.example")
    code = code_in(world, mail.values["link"], "invitation")
    assert (
        world.call("POST", f"{APP}/invitations/accept", {"code": code}, session=world.sign_in(gina)).status_code == 200
    )
    # a subdomain
    assert sign_up(world, "hugo@sub.acme.example").status_code == 202
    hugo = user_by(world, "hugo@sub.acme.example")
    assert hugo is not None
    verified(world, "hugo@sub.acme.example", hugo)
    for user in (erin, frank, gina, hugo):
        assert user.id not in inst.member_ids(inst.acme), user.email
    assert gina.id in inst.member_ids(globex)


# --- open sign-up limits (decision 23) --------------------------------------------------------------------------------


def test_open_sign_ups_from_one_address_are_limited(inst: Inst) -> None:
    world = inst.world
    open_sign_up(inst)
    for number in range(20):
        assert sign_up(world, f"s{number}@x.example", address="192.0.2.50").status_code == 202
    answer = problem(sign_up(world, "s20@x.example", address="192.0.2.50"), 429, "throttle.wait")
    assert 0 < answer["params"]["seconds"] <= 3600
    assert user_by(world, "s20@x.example") is None
    assert sign_up(world, "s20@x.example", address="192.0.2.51").status_code == 202
    world.clock.advance(HOUR)
    assert sign_up(world, "s21@x.example", address="192.0.2.50").status_code == 202


def test_accounts_and_organizations_are_found_in_any_case_beyond_ascii(inst: Inst) -> None:
    """SQLite's own `lower()` folds A to Z only."""
    ozlem = inst.world.user("oezlem@x.example", "Özlem Ünal")
    inst.world.organization("Ärztehaus Österreich", ozlem)
    for query in ("özlem", "ÖZLEM", "ünal"):
        assert [item["id"] for item in inst.ok("GET", f"/instance/users?q={query}")["items"]] == [str(ozlem.id)]
    for query in ("ärzte", "ÄRZTEHAUS", "österreich"):
        names = [item["name"] for item in inst.ok("GET", f"/instance/organizations?q={query}")["items"]]
        assert names == ["Ärztehaus Österreich"], query
