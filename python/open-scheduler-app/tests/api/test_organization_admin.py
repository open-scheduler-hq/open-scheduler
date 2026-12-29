"""The organization admin API (M7 spec §6.4): settings,
members, groups, `require_2fa`. Acme's library roles are made through the library in the setup: Alice is its owner
(the `owner` role), Bob an admin whose role lacks `booking.view_private`, Carol a member without a role."""

import secrets as real_secrets
import threading
import time
import uuid
from collections.abc import Callable, Generator
from contextlib import contextmanager
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any, Literal

import pytest
from sqlalchemy import delete, select, update

from open_scheduler.engine.fields import PURGED_PRINCIPAL, FieldDef, FieldType
from open_scheduler.errors import SchedulerError
from open_scheduler.hooks import User
from open_scheduler.permissions import PERMISSIONS
from open_scheduler.schemas import Principal, ResourceIn, ResourceTypeIn, RoleAssignmentIn, RoleIn
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import RoleAssignment
from open_scheduler_app import tokens
from open_scheduler_app.admins import admin_people, admin_principals
from open_scheduler_app.api import routes_organization
from open_scheduler_app.api.schemas import GroupMembersIn, OrganizationPatchIn
from open_scheduler_app.errors import AppError
from open_scheduler_app.org_settings import OrganizationSettings, organization_settings, store_settings
from open_scheduler_app.organizations import group_ids
from open_scheduler_app.sessions import SessionStarted
from open_scheduler_app.storage import (
    ApiTokenRow,
    GroupMemberRow,
    GroupRow,
    MembershipRow,
    OidcProviderRow,
    OrganizationRow,
    SessionRow,
    UserRow,
    reading,
    writing,
)
from open_scheduler_app.tokens import create_token
from open_scheduler_app.web import Caller

from .conftest import World, problem

APP = "/api/app/v1"
ADMIN_PERMISSIONS = [p for p in PERMISSIONS if p != "booking.view_private"]


@dataclass
class Acme:
    world: World
    id: uuid.UUID
    alice: UserRow  # owner
    bob: UserRow  # admin without booking.view_private
    carol: UserRow  # member
    admin_role: uuid.UUID
    private_role: uuid.UUID  # workspace.view and booking.view_private
    viewer_role: uuid.UUID  # workspace.view
    owner_role: uuid.UUID

    @contextmanager
    def library(self, user: UserRow) -> Generator[SchedulerSession]:
        """The library, as `user` in Acme, with their groups."""
        with reading(self.world.database) as s:
            groups = group_ids(s, self.id, user.id)
        with self.world.state.scheduler.session(str(self.id), User(id=str(user.id), groups=groups)) as ss:
            yield ss

    def session(self, user: UserRow) -> SessionStarted:
        return self.world.sessions.get(user.id) or self.world.sign_in(user, self.id)

    def call(self, user: UserRow, method: str, path: str, body: Any = None) -> Any:
        return self.world.call(method, APP + path, body, session=self.session(user), organization=self.id)

    def provider(self, slug: str) -> None:
        """A saved OIDC provider of this slug (written directly), so the groups whose source names it are synced."""
        now = self.world.clock.now()
        with writing(self.world.database) as s:
            s.add(OidcProviderRow(slug=slug, name=slug, issuer="https://id.example.test", client_id="open-scheduler",
                                  client_secret=None, created_at=now, updated_at=now))  # fmt: skip

    def group(self, name: str, *members: UserRow, role: uuid.UUID | None = None, source: str = "manual") -> uuid.UUID:
        """A group of Acme with these members (written directly), and `role` assigned to it tenant-wide."""
        group_id = uuid.uuid4()
        with writing(self.world.database) as s:
            s.add(
                GroupRow(
                    id=group_id, organization_id=self.id, name=name, source=source, created_at=self.world.clock.now()
                )
            )
            s.flush()
            for user in members:
                s.add(GroupMemberRow(group_id=group_id, user_id=user.id))
        if role is not None:
            self.assign(role, "group", str(group_id))
        return group_id

    def assign(
        self, role: uuid.UUID, kind: Literal["user", "group"], principal: str, workspace_id: uuid.UUID | None = None
    ) -> uuid.UUID:
        with self.library(self.alice) as ss:
            given = RoleAssignmentIn(
                role_id=role, principal=Principal(kind=kind, id=principal), workspace_id=workspace_id
            )  # type: ignore[arg-type]
            return ss.role_assignments.create(given).id

    def members_of(self, group_id: uuid.UUID) -> set[uuid.UUID]:
        with reading(self.world.database) as s:
            return set(s.scalars(select(GroupMemberRow.user_id).where(GroupMemberRow.group_id == group_id)))

    def member_ids(self) -> set[uuid.UUID]:
        with reading(self.world.database) as s:
            return set(s.scalars(select(MembershipRow.user_id).where(MembershipRow.organization_id == self.id)))

    def assignments(self) -> list[RoleAssignment]:
        """Acme's role assignments, read as the library's own (no hook asked)."""
        with self.world.state.scheduler.db.session(str(self.id)) as s:
            return list(s.scalars(select(RoleAssignment)))

    def assignments_of(self, principal: str) -> int:
        return len([a for a in self.assignments() if a.principal_id == principal])

    def caller(self, user: UserRow) -> Caller:
        with reading(self.world.database) as s:
            groups = group_ids(s, self.id, user.id)
        return Caller(
            user_id=user.id,
            display_name=user.display_name,
            session_id=uuid.uuid4(),
            organization_id=self.id,
            organization_ids=(self.id,),
            groups=groups,
        )


@pytest.fixture
def acme(world: World) -> Acme:
    return make_acme(world)


def make_acme(world: World) -> Acme:
    """Acme in `world`: Alice its owner, Bob an admin, Carol a member, and its roles."""
    alice = world.user("alice@x.example", "Alice Acme")
    bob = world.user("bob@x.example", "Bob Acme")
    carol = world.user("carol@x.example", "Carol Acme")
    org = world.organization("Acme", alice)
    world.state.scheduler.bootstrap_owner(str(org), str(alice.id))
    with writing(world.database) as s:
        for user in (bob, carol):
            s.add(MembershipRow(organization_id=org, user_id=user.id, joined_at=world.clock.now()))
    with world.state.scheduler.session(str(org), User(id=str(alice.id))) as ss:
        admin = ss.roles.create(RoleIn(name="Acme admin", permissions=ADMIN_PERMISSIONS)).id  # type: ignore[arg-type]
        private = ss.roles.create(
            RoleIn(name="Private data", permissions=["workspace.view", "booking.view_private"])
        ).id  # type: ignore[arg-type]
        viewer = ss.roles.create(RoleIn(name="Reader", permissions=["workspace.view"])).id  # type: ignore[arg-type]
        owner = next(role.id for role in ss.roles.list(limit=100).items if role.preset == "owner")
        ss.role_assignments.create(RoleAssignmentIn(role_id=admin, principal=Principal(kind="user", id=str(bob.id))))  # type: ignore[arg-type]
    return Acme(world, org, alice, bob, carol, admin, private, viewer, owner)


def nothing_changed(acme: Acme, before: Any) -> None:
    assert snapshot(acme) == before


def snapshot(acme: Acme) -> Any:
    with reading(acme.world.database) as s:
        groups = sorted(
            (str(g.id), g.name) for g in s.scalars(select(GroupRow).where(GroupRow.organization_id == acme.id))
        )
        members = sorted(
            str(row) for row in s.scalars(select(MembershipRow.user_id).where(MembershipRow.organization_id == acme.id))
        )
        group_members = sorted(
            (str(row.group_id), str(row.user_id))
            for row in s.scalars(select(GroupMemberRow).join(GroupRow).where(GroupRow.organization_id == acme.id))
        )
        organization = s.get(OrganizationRow, acme.id)
        assert organization is not None
        settings = dict(organization.settings)
    assignments = sorted(str(a.id) for a in acme.assignments())
    return groups, members, group_members, settings, assignments


# --- who may ---------------------------------------------------------------------------------------------------------

ROUTES: list[tuple[str, str, Any]] = [
    ("GET", "/organization", None),
    ("PATCH", "/organization", {"invitation_days": 3}),
    ("GET", "/organization/members", None),
    ("PATCH", "/organization/members/{user}", {"groups": []}),
    ("DELETE", "/organization/members/{user}", None),
    ("GET", "/organization/groups", None),
    ("POST", "/organization/groups", {"name": "New"}),
    ("PATCH", "/organization/groups/{group}", {"name": "Renamed"}),
    ("DELETE", "/organization/groups/{group}", None),
    ("PUT", "/organization/groups/{group}/members", {"user_ids": []}),
]


@pytest.mark.parametrize(("method", "path", "body"), ROUTES, ids=[f"{m} {p}" for m, p, _ in ROUTES])
def test_a_member_without_tenant_admin_is_refused(acme: Acme, method: str, path: str, body: Any) -> None:
    group = acme.group("Lab", acme.alice)
    before = snapshot(acme)
    concrete = path.format(user=acme.alice.id, group=group)
    problem(acme.call(acme.carol, method, concrete, body), 403, "forbidden")
    nothing_changed(acme, before)


@pytest.mark.parametrize(("method", "path", "body"), ROUTES, ids=[f"{m} {p}" for m, p, _ in ROUTES])
def test_a_cookie_write_names_the_organization(acme: Acme, method: str, path: str, body: Any) -> None:
    if method == "GET":
        return
    group = acme.group("Lab", acme.alice)
    session = acme.session(acme.alice)
    concrete = APP + path.format(user=acme.carol.id, group=group)
    problem(acme.world.call(method, concrete, body, session=session), 403, "organization.required")


def test_another_organizations_ids_are_404(acme: Acme) -> None:
    world = acme.world
    dave = world.user("dave@x.example")
    globex = world.organization("Globex", dave)
    with writing(world.database) as s:
        theirs = GroupRow(id=uuid.uuid4(), organization_id=globex, name="Theirs", created_at=world.clock.now())
        s.add(theirs)
    for method, path, body in ROUTES:
        if "{user}" in path:
            for user in (dave.id, uuid.uuid4()):
                problem(acme.call(acme.alice, method, path.format(user=user), body), 404, "member.not_found")
        if "{group}" in path:
            for group in (theirs.id, uuid.uuid4()):
                problem(acme.call(acme.alice, method, path.format(group=group), body), 404, "group.not_found")


# --- settings --------------------------------------------------------------------------------------------------------


def test_reading_and_changing_the_settings(acme: Acme) -> None:
    read = acme.call(acme.bob, "GET", "/organization")
    assert read.status_code == 200, read.text
    assert read.json() == {
        "id": str(acme.id),
        "name": "Acme",
        "require_2fa": "off",
        "default_groups": [],
        "invitation_days": 7,
        "token_max_days": None,
        "language": None,
        "country": None,
        "region": None,
        "time_zone": None,
    }
    lab = acme.group("Lab", role=acme.viewer_role)
    body = {"name": "Acme Inc", "default_groups": [str(lab)], "invitation_days": 30, "token_max_days": 3650}
    changed = acme.call(acme.bob, "PATCH", "/organization", body)
    assert changed.status_code == 200, changed.text
    assert changed.json() == {
        "id": str(acme.id),
        "require_2fa": "off",
        "language": None,
        "country": None,
        "region": None,
        "time_zone": None,
        **body,
    }
    cleared = acme.call(acme.alice, "PATCH", "/organization", {"token_max_days": None, "default_groups": []})
    assert cleared.json()["token_max_days"] is None and cleared.json()["default_groups"] == []
    assert cleared.json()["invitation_days"] == 30
    required = acme.call(acme.bob, "PATCH", "/organization", {"require_2fa": "admins"})
    assert required.status_code == 200 and required.json()["require_2fa"] == "admins"
    problem(acme.call(acme.bob, "GET", "/organization"), 403, "second_factor.setup_required")  # he has none


def test_the_organizations_language(acme: Acme) -> None:
    """The language of its emails to people who chose none."""
    changed = acme.call(acme.bob, "PATCH", "/organization", {"language": "de"})
    assert changed.status_code == 200, changed.text
    assert changed.json()["language"] == "de"
    assert acme.call(acme.alice, "GET", "/organization").json()["language"] == "de"
    kept = acme.call(acme.bob, "PATCH", "/organization", {"invitation_days": 3})
    assert kept.json()["language"] == "de"
    cleared = acme.call(acme.bob, "PATCH", "/organization", {"language": None})
    assert cleared.status_code == 200 and cleared.json()["language"] is None


def test_the_organizations_basics(acme: Acme) -> None:
    """M10 spec §8.1: its country, region and time zone, the products' defaults."""
    body = {"country": "DE", "region": "BY", "time_zone": "Europe/Berlin"}
    changed = acme.call(acme.bob, "PATCH", "/organization", body)
    assert changed.status_code == 200, changed.text
    assert {key: changed.json()[key] for key in body} == body
    kept = acme.call(acme.bob, "PATCH", "/organization", {"region": "BE"})
    assert kept.json()["country"] == "DE" and kept.json()["region"] == "BE"
    moved = acme.call(acme.bob, "PATCH", "/organization", {"country": "AT"})  # Berlin isn't a region of Austria
    assert (moved.json()["country"], moved.json()["region"], moved.json()["time_zone"]) == ("AT", None, "Europe/Berlin")
    cleared = acme.call(acme.bob, "PATCH", "/organization", {"country": None, "time_zone": None})
    assert (cleared.json()["country"], cleared.json()["region"], cleared.json()["time_zone"]) == (None, None, None)


@pytest.mark.parametrize(
    ("body", "field", "code"),
    [
        ({"country": "XX"}, "country", "country.unknown"),
        ({"country": "de"}, "country", "country.unknown"),
        ({"country": "DE", "region": "ZZ"}, "region", "region.unknown"),
        ({"region": "BY"}, "region", "region.unknown"),  # no country
        ({"time_zone": "Mars/Base"}, "time_zone", "zone.unknown"),
        ({"time_zone": "europe/berlin"}, "time_zone", "zone.unknown"),
    ],
)
def test_the_basics_are_checked(acme: Acme, body: dict[str, Any], field: str, code: str) -> None:
    before = snapshot(acme)
    answer = problem(acme.call(acme.alice, "PATCH", "/organization", body), 422, "validation_failed")
    assert [(error["code"], error["path"]) for error in answer["errors"]] == [(code, ["body", field])]
    nothing_changed(acme, before)


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"name": ""}, "name"),
        ({"name": "a\nb"}, "name"),
        ({"require_2fa": "sometimes"}, "require_2fa"),
        ({"invitation_days": 0}, "invitation_days"),
        ({"invitation_days": 31}, "invitation_days"),
        ({"invitation_days": True}, "invitation_days"),
        ({"token_max_days": 0}, "token_max_days"),
        ({"token_max_days": 3651}, "token_max_days"),
        ({"default_groups": ["nonsense"]}, "default_groups"),
        ({"language": "fr"}, "language"),
        ({"unknown": 1}, "unknown"),
    ],
)
def test_each_settings_field_is_checked(acme: Acme, body: dict[str, Any], field: str) -> None:
    before = snapshot(acme)
    answer = problem(acme.call(acme.alice, "PATCH", "/organization", body), 422, "validation_failed")
    assert any(field in error["path"] for error in answer["errors"]), answer
    nothing_changed(acme, before)


def test_default_groups_are_this_organizations_manual_groups_the_admin_can_give(acme: Acme) -> None:
    world = acme.world
    dave = world.user("dave@x.example")
    globex = world.organization("Globex", dave)
    with writing(world.database) as s:
        theirs = GroupRow(id=uuid.uuid4(), organization_id=globex, name="Theirs", created_at=world.clock.now())
        s.add(theirs)
    acme.provider("corp")
    synced = acme.group("Synced", source="oidc:corp")
    private = acme.group("Private", role=acme.private_role)
    before = snapshot(acme)
    for group, code in ((theirs.id, "group.not_found"), (synced, "group.synced")):
        answer = problem(
            acme.call(acme.alice, "PATCH", "/organization", {"default_groups": [str(group)]}), 422, "validation_failed"
        )
        assert [(e["code"], e["path"]) for e in answer["errors"]] == [(code, ["body", "default_groups", 0])]
    problem(acme.call(acme.bob, "PATCH", "/organization", {"default_groups": [str(private)]}), 403, "forbidden")
    nothing_changed(acme, before)
    assert acme.call(acme.alice, "PATCH", "/organization", {"default_groups": [str(private)]}).status_code == 200
    assert acme.call(acme.bob, "PATCH", "/organization", {"invitation_days": 9}).status_code == 200  # kept as it was


def test_default_groups_set_while_another_admin_changes_them_add_only_what_was_checked(
    acme: Acme, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Bob, who can't give Private, sends the default groups as he read them, so nothing needs a check;
    Alice takes Private out meanwhile. Bob's write keeps her change: it adds only groups it checked."""
    world = acme.world
    private = acme.group("Private", role=acme.private_role)
    assert acme.call(acme.alice, "PATCH", "/organization", {"default_groups": [str(private)]}).status_code == 200
    real = writing
    alice_first = [True]

    def meanwhile(database: Any) -> Any:
        if alice_first.pop():
            with real(database) as s:
                row = s.get(OrganizationRow, acme.id)
                assert row is not None
                store_settings(row, OrganizationSettings(default_groups=()))
        return real(database)

    monkeypatch.setattr(routes_organization, "writing", meanwhile)
    body = OrganizationPatchIn(default_groups=[private])
    answer = routes_organization.patch_organization(body, world.state, acme.caller(acme.bob))
    assert answer.default_groups == []
    with reading(world.database) as s:
        row = s.get(OrganizationRow, acme.id)
        assert row is not None and organization_settings(row).default_groups == ()


# --- members ---------------------------------------------------------------------------------------------------------


def test_the_members_list(acme: Acme) -> None:
    world = acme.world
    lab = acme.group("Lab", acme.carol)
    world.totp_for(acme.bob)
    with writing(world.database) as s:
        s.execute(update(UserRow).where(UserRow.id == acme.carol.id).values(disabled_at=world.clock.now()))
    listed = acme.call(acme.alice, "GET", "/organization/members")
    assert listed.status_code == 200, listed.text
    items = {item["email"]: item for item in listed.json()["items"]}
    assert set(items) == {"alice@x.example", "bob@x.example", "carol@x.example"}
    carol = items["carol@x.example"]
    assert set(carol) == {
        "id",
        "email",
        "display_name",
        "groups",
        "totp",
        "disabled",
        "last_sign_in_at",
        "last_sign_in_how",
        "joined_at",
    }
    assert (carol["groups"], carol["disabled"], carol["totp"]) == ([str(lab)], True, False)
    assert (carol["last_sign_in_at"], carol["last_sign_in_how"]) == (None, None)
    bob = items["bob@x.example"]
    assert bob["totp"] is True and bob["last_sign_in_how"] == "password" and bob["last_sign_in_at"] is not None
    people = acme.call(acme.alice, "GET", "/organization/people").json()["items"]
    assert str(acme.carol.id) not in {item["id"] for item in people}  # part C's M10


def test_names_are_found_and_compared_in_any_case_beyond_ascii(acme: Acme) -> None:
    """SQLite's own `lower()` folds A to Z only; both databases must find "Özlem" by "özlem" and refuse "ärzte" beside
    "Ärzte"."""
    world = acme.world
    for email, name in (("oezlem@y.example", "Özlem Ünal"), ("oemer@y.example", "Ömer Müller")):
        user = world.user(email, name)
        with writing(world.database) as s:
            s.add(MembershipRow(organization_id=acme.id, user_id=user.id, joined_at=world.clock.now()))
    for query in ("özlem", "ÖZLEM", "ünal"):
        members = acme.call(acme.alice, "GET", f"/organization/members?q={query}").json()["items"]
        assert [item["display_name"] for item in members] == ["Özlem Ünal"], query
        people = acme.call(acme.alice, "GET", f"/organization/people?q={query}").json()["items"]
        assert [item["display_name"] for item in people] == ["Özlem Ünal"], query
    assert acme.call(acme.alice, "POST", "/organization/groups", {"name": "Ärzte"}).status_code == 201
    for name in ("ärzte", "ÄRZTE"):
        problem(acme.call(acme.alice, "POST", "/organization/groups", {"name": name}), 409, "group.name_taken")


def test_members_are_found_by_name_or_email_and_paged(acme: Acme) -> None:
    world = acme.world
    for number in range(5):
        user = world.user(f"person{number}@y.example", f"Person {number}")
        with writing(world.database) as s:
            s.add(MembershipRow(organization_id=acme.id, user_id=user.id, joined_at=world.clock.now()))
    by_name = acme.call(acme.alice, "GET", "/organization/members?q=bob%20acme").json()["items"]
    assert [item["email"] for item in by_name] == ["bob@x.example"]
    by_email = acme.call(acme.alice, "GET", "/organization/members?q=Y.EXAMPLE").json()["items"]
    assert len(by_email) == 5
    assert acme.call(acme.alice, "GET", "/organization/members?q=%25").json()["items"] == []
    assert acme.call(acme.alice, "GET", "/organization/members?q=_").json()["items"] == []
    seen: list[str] = []
    cursor = None
    while True:
        query = "?limit=3" + (f"&cursor={cursor}" if cursor else "")
        page = acme.call(acme.alice, "GET", f"/organization/members{query}").json()
        seen += [item["id"] for item in page["items"]]
        cursor = page["next_cursor"]
        if cursor is None:
            break
    assert len(seen) == len(set(seen)) == 8
    problem(acme.call(acme.alice, "GET", "/organization/members?cursor=nonsense"), 422, "cursor.invalid")


def test_setting_a_members_groups(acme: Acme) -> None:
    lab = acme.group("Lab", role=acme.viewer_role)
    team = acme.group("Team")
    changed = acme.call(acme.bob, "PATCH", f"/organization/members/{acme.carol.id}", {"groups": [str(lab), str(team)]})
    assert changed.status_code == 200, changed.text
    assert sorted(changed.json()["groups"]) == sorted([str(lab), str(team)])
    assert acme.members_of(lab) == {acme.carol.id}
    acme.provider("corp")
    synced = acme.group("Synced", source="oidc:corp")
    body = {"groups": [str(lab), str(synced)]}
    problem(acme.call(acme.bob, "PATCH", f"/organization/members/{acme.carol.id}", body), 409, "group.synced")
    answer = problem(
        acme.call(acme.bob, "PATCH", f"/organization/members/{acme.carol.id}", {"groups": [str(uuid.uuid4())]}),
        422,
        "validation_failed",
    )
    assert answer["errors"][0]["code"] == "group.not_found"


def booking_for(acme: Acme, user: UserRow) -> str:
    """A booking for `user`, made by Alice through the library's API."""

    def made(path: str, body: dict[str, Any]) -> str:
        response = acme.world.call(
            "POST", f"/api/v1{path}", body, session=acme.session(acme.alice), organization=acme.id
        )
        assert response.status_code == 201, response.text
        return response.json()["id"]

    workspace = made("/workspaces", {"name": "Lab"})
    kind = made("/resource-types", {"name": "Device"})
    resource = made("/resources", {"resource_type_id": kind, "name": "Microscope"})
    made(f"/workspaces/{workspace}/nodes", {"resource_id": resource})
    booking_type = made("/booking-types", {"workspace_id": workspace, "name": "Use"})
    return made(
        "/bookings",
        {
            "booking_type_id": booking_type,
            "start": "2026-12-08T09:00:00Z",
            "end": "2026-12-08T10:00:00Z",
            "resources": [{"resource_id": resource}],
            "booked_for": str(user.id),
        },
    )


def test_removing_a_member(acme: Acme) -> None:
    world = acme.world
    booking = booking_for(acme, acme.carol)
    globex = world.organization("Globex", acme.carol)
    lab = acme.group("Lab", acme.carol, role=acme.viewer_role)
    acme.assign(acme.viewer_role, "user", str(acme.carol.id))
    carols = world.sign_in(acme.carol, acme.id)
    made = world.call("POST", f"{APP}/me/tokens", {"name": "CI"}, session=carols)
    assert made.status_code == 201
    world.secrets.secret(made.json()["token"])
    elsewhere = world.call("POST", f"{APP}/me/tokens", {"name": "CI", "organization_id": str(globex)}, session=carols)
    world.secrets.secret(elsewhere.json()["token"])
    assert acme.assignments_of(str(acme.carol.id)) == 1
    removed = acme.call(acme.bob, "DELETE", f"/organization/members/{acme.carol.id}")
    assert removed.status_code == 204, removed.text
    assert acme.carol.id not in acme.member_ids()
    assert acme.members_of(lab) == set()
    with reading(world.database) as s:
        tokens = s.scalars(select(ApiTokenRow).where(ApiTokenRow.user_id == acme.carol.id)).all()
        assert [token.organization_id for token in tokens] == [globex]
        row = s.get(SessionRow, carols.row_id)
        assert row is not None and row.organization_id is None
    assert acme.assignments_of(str(acme.carol.id)) == 0
    session = world.call("GET", f"{APP}/session", session=carols).json()
    assert session["current_organization"] == str(globex)
    kept = world.call("GET", f"/api/v1/bookings/{booking}", session=acme.session(acme.alice), organization=acme.id)
    assert kept.status_code == 200 and kept.json()["booked_for"] == str(acme.carol.id)  # her bookings stay


def test_an_admin_removes_themselves_unless_last(acme: Acme) -> None:
    with acme.library(acme.alice) as ss:  # Bob's role holds tenant.admin: take it, so Alice is the only admin
        for assignment in ss.role_assignments.list(limit=500).items:
            if assignment.principal.id == str(acme.bob.id):
                ss.role_assignments.delete(assignment.id)
    problem(acme.call(acme.alice, "DELETE", f"/organization/members/{acme.alice.id}"), 409, "member.last_admin")
    acme.assign(acme.owner_role, "user", str(acme.bob.id))
    assert acme.call(acme.alice, "DELETE", f"/organization/members/{acme.alice.id}").status_code == 204
    assert acme.alice.id not in acme.member_ids()


# --- groups ----------------------------------------------------------------------------------------------------------


def test_groups_are_made_listed_renamed_and_deleted(acme: Acme) -> None:
    made = acme.call(acme.bob, "POST", "/organization/groups", {"name": " Lab ", "description": "The lab"})
    assert made.status_code == 201, made.text
    group = made.json()
    assert (group["name"], group["description"], group["source"], group["member_ids"]) == (
        "Lab",
        "The lab",
        "manual",
        [],
    )
    problem(acme.call(acme.bob, "POST", "/organization/groups", {"name": "LAB"}), 409, "group.name_taken")
    put = acme.call(acme.bob, "PUT", f"/organization/groups/{group['id']}/members", {"user_ids": [str(acme.carol.id)]})
    assert put.status_code == 200 and put.json()["member_ids"] == [str(acme.carol.id)]
    renamed = acme.call(acme.bob, "PATCH", f"/organization/groups/{group['id']}", {"name": "Labs", "description": ""})
    assert renamed.status_code == 200 and (renamed.json()["name"], renamed.json()["description"]) == ("Labs", "")
    other = acme.call(acme.bob, "POST", "/organization/groups", {"name": "Team"}).json()
    problem(
        acme.call(acme.bob, "PATCH", f"/organization/groups/{other['id']}", {"name": "labs"}), 409, "group.name_taken"
    )
    listed = acme.call(acme.bob, "GET", "/organization/groups").json()["items"]
    assert [item["name"] for item in listed] == ["Labs", "Team"]
    assert acme.call(acme.bob, "DELETE", f"/organization/groups/{group['id']}").status_code == 204
    assert [item["name"] for item in acme.call(acme.bob, "GET", "/organization/groups").json()["items"]] == ["Team"]


def test_groups_are_listed_by_name_whatever_their_case_and_accents(acme: Acme) -> None:
    for name in ("Zebra", "ökologie", "Optik", "Office"):
        assert acme.call(acme.bob, "POST", "/organization/groups", {"name": name}).status_code == 201
    listed = acme.call(acme.bob, "GET", "/organization/groups").json()["items"]
    assert [item["name"] for item in listed] == ["Office", "ökologie", "Optik", "Zebra"]


def test_a_deleted_group_leaves_the_resources_principals_fields(acme: Acme) -> None:
    """Fields naming a deleted group would keep waiting for it: nobody could book, and a field stage would never fall
    back to the holders of `booking.approve`. Others in the field stay."""
    lab = acme.group("Lab users", acme.carol)
    named = [{"kind": "group", "id": str(lab)}, {"kind": "user", "id": str(acme.bob.id)}]
    qualified = FieldDef(key="qualified", label="Qualified", type=FieldType.PRINCIPALS)
    with acme.library(acme.alice) as ss:
        kind = ss.resource_types.create(ResourceTypeIn(name="Instrument", field_defs=[qualified]))
        both = ss.resources.create(ResourceIn(resource_type_id=kind.id, name="Both", fields={"qualified": named}))
        only = ss.resources.create(ResourceIn(resource_type_id=kind.id, name="Only", fields={"qualified": named[:1]}))
    assert acme.call(acme.alice, "DELETE", f"/organization/groups/{lab}").status_code == 204
    with acme.library(acme.alice) as ss:
        assert ss.resources.get(both.id).fields == {"qualified": named[1:]}
        assert ss.resources.get(only.id).fields == {"qualified": [PURGED_PRINCIPAL]}


def test_a_group_says_whether_a_provider_sets_its_members(acme: Acme) -> None:
    """`synced`: a group of a provider that exists, enabled or not; not a manual one, nor one
    whose provider is gone, which the server treats as manual. Every answer that carries a group says it."""
    acme.provider("corp")
    synced = acme.group("Synced", source="oidc:corp")
    orphan = acme.group("Orphan", source="oidc:gone")
    made = acme.call(acme.alice, "POST", "/organization/groups", {"name": "Lab"})
    assert made.status_code == 201 and made.json()["synced"] is False
    items = acme.call(acme.alice, "GET", "/organization/groups").json()["items"]
    listed = {item["name"]: item["synced"] for item in items}
    assert listed == {"Lab": False, "Orphan": False, "Synced": True}
    described = acme.call(acme.alice, "PATCH", f"/organization/groups/{synced}", {"description": "From Corp"})
    assert described.status_code == 200 and described.json()["synced"] is True
    put = acme.call(acme.alice, "PUT", f"/organization/groups/{orphan}/members", {"user_ids": [str(acme.carol.id)]})
    assert put.status_code == 200 and put.json()["synced"] is False


def test_a_groups_members_are_active_members(acme: Acme) -> None:
    lab = acme.group("Lab")
    outsider = acme.world.user("dave@x.example")
    for given in ([str(outsider.id)], [str(uuid.uuid4())], [str(acme.carol.id), str(acme.carol.id)]):
        answer = problem(
            acme.call(acme.alice, "PUT", f"/organization/groups/{lab}/members", {"user_ids": given}),
            422,
            "validation_failed",
        )
        assert answer["errors"][0]["path"][:2] == ["body", "user_ids"]
    acme.provider("corp")
    synced = acme.group("Synced", source="oidc:corp")
    problem(
        acme.call(acme.alice, "PUT", f"/organization/groups/{synced}/members", {"user_ids": []}), 409, "group.synced"
    )


def test_a_groups_members_set_while_another_admin_changes_them_change_only_what_was_checked(
    acme: Acme, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Bob, who can't give Private, sends its members as he read them, so nothing needs a check; Alice
    takes Carol out meanwhile. Bob's write keeps her change: it changes only what it checked."""
    world = acme.world
    private = acme.group("Private", acme.carol, role=acme.private_role)
    real = admin_principals

    def meanwhile(scheduler: Any, organization: uuid.UUID) -> Any:  # after Bob's read, before Bob's write
        with writing(world.database) as s:
            s.execute(delete(GroupMemberRow).where(GroupMemberRow.group_id == private))
        return real(scheduler, organization)

    monkeypatch.setattr(routes_organization, "admin_principals", meanwhile)
    body = GroupMembersIn(user_ids=[acme.carol.id])
    routes_organization.set_group_members(private, body, world.state, acme.caller(acme.bob))
    assert acme.members_of(private) == set()


def test_giving_only_what_one_holds(acme: Acme) -> None:
    """Bob lacks `booking.view_private`, which the Private group's role holds."""
    private = acme.group("Private", role=acme.private_role)
    before = snapshot(acme)
    refused = [
        ("PATCH", f"/organization/members/{acme.carol.id}", {"groups": [str(private)]}),
        ("PATCH", f"/organization/members/{acme.bob.id}", {"groups": [str(private)]}),
        ("PUT", f"/organization/groups/{private}/members", {"user_ids": [str(acme.carol.id)]}),
        ("DELETE", f"/organization/groups/{private}", None),
        ("PATCH", "/organization", {"default_groups": [str(private)]}),
    ]
    for method, path, body in refused:
        problem(acme.call(acme.bob, method, path, body), 403, "forbidden")
    nothing_changed(acme, before)
    assert (
        acme.call(
            acme.alice, "PUT", f"/organization/groups/{private}/members", {"user_ids": [str(acme.carol.id)]}
        ).status_code
        == 200
    )
    before = snapshot(acme)
    for method, path, body in [
        ("PATCH", f"/organization/members/{acme.carol.id}", {"groups": []}),
        ("PUT", f"/organization/groups/{private}/members", {"user_ids": []}),
        ("DELETE", f"/organization/members/{acme.carol.id}", None),
    ]:
        problem(acme.call(acme.bob, method, path, body), 403, "forbidden")
    nothing_changed(acme, before)
    renamed = acme.call(acme.bob, "PATCH", f"/organization/groups/{private}", {"name": "Private data"})
    assert renamed.status_code == 200


def test_the_101st_assignment_is_checked_too(acme: Acme) -> None:
    many = acme.group("Many")
    with acme.library(acme.alice) as ss:
        for number in range(100):
            role = ss.roles.create(RoleIn(name=f"Viewer {number}", permissions=["workspace.view"])).id  # type: ignore[arg-type]
            ss.role_assignments.create(RoleAssignmentIn(role_id=role, principal=Principal(kind="group", id=str(many))))  # type: ignore[arg-type]
    acme.assign(acme.private_role, "group", str(many))
    before = snapshot(acme)
    body = {"user_ids": [str(acme.carol.id)]}
    problem(acme.call(acme.bob, "PUT", f"/organization/groups/{many}/members", body), 403, "forbidden")
    nothing_changed(acme, before)


# --- the last admin ---------------------------------------------------------------------------------------------------


def only_admin_through_a_group(acme: Acme) -> uuid.UUID:
    """Alice is Acme's only admin, through the Admins group: her own assignment and Bob's are gone."""
    admins = acme.group("Admins", acme.alice, role=acme.owner_role)
    with acme.library(acme.alice) as ss:
        for assignment in ss.role_assignments.list(limit=500).items:
            if assignment.principal.kind == "user":
                ss.role_assignments.delete(assignment.id)
    return admins


def test_an_empty_group_with_the_owner_role_is_no_other_admin(acme: Acme) -> None:
    leads = acme.group("Leads", role=acme.owner_role)
    with acme.library(acme.alice) as ss:
        for assignment in ss.role_assignments.list(limit=500).items:
            if assignment.principal.id == str(acme.bob.id):
                ss.role_assignments.delete(assignment.id)
    [alices] = [a for a in acme.assignments() if a.principal_id == str(acme.alice.id)]

    def give_up() -> Any:
        path = f"/api/v1/role-assignments/{alices.id}"
        return acme.world.call("DELETE", path, session=acme.session(acme.alice), organization=acme.id)

    before = snapshot(acme)
    problem(give_up(), 409, "role_assignment.last_admin")
    nothing_changed(acme, before)
    path = f"/organization/groups/{leads}/members"
    assert acme.call(acme.alice, "PUT", path, {"user_ids": [str(acme.bob.id)]}).status_code == 200
    assert give_up().status_code == 204


def test_the_last_admin_stays(acme: Acme) -> None:
    admins = only_admin_through_a_group(acme)
    before = snapshot(acme)
    attempts = [
        ("PATCH", f"/organization/members/{acme.alice.id}", {"groups": []}),
        ("PUT", f"/organization/groups/{admins}/members", {"user_ids": []}),
        ("DELETE", f"/organization/groups/{admins}", None),
        ("DELETE", f"/organization/members/{acme.alice.id}", None),
    ]
    for method, path, body in attempts:
        problem(acme.call(acme.alice, method, path, body), 409, "member.last_admin")
        nothing_changed(acme, before)
    acme.call(
        acme.alice,
        "PUT",
        f"/organization/groups/{admins}/members",
        {"user_ids": [str(acme.alice.id), str(acme.bob.id)]},
    )
    assert acme.call(acme.alice, "PATCH", f"/organization/members/{acme.bob.id}", {"groups": []}).status_code == 200


def test_with_a_second_admin_each_passes(acme: Acme) -> None:
    admins = only_admin_through_a_group(acme)
    acme.assign(acme.owner_role, "user", str(acme.bob.id))
    assert acme.call(acme.alice, "PATCH", f"/organization/members/{acme.alice.id}", {"groups": []}).status_code == 200
    assert (
        acme.call(
            acme.bob, "PUT", f"/organization/groups/{admins}/members", {"user_ids": [str(acme.alice.id)]}
        ).status_code
        == 200
    )
    assert acme.call(acme.bob, "PUT", f"/organization/groups/{admins}/members", {"user_ids": []}).status_code == 200
    assert acme.call(acme.bob, "DELETE", f"/organization/groups/{admins}").status_code == 204
    assert acme.assignments_of(str(admins)) == 0
    assert acme.call(acme.bob, "DELETE", f"/organization/members/{acme.alice.id}").status_code == 204


def race(*attempts: Callable[[], object]) -> list[object]:
    barrier = threading.Barrier(len(attempts))
    outcomes: list[object] = []

    def run(attempt: Callable[[], object]) -> None:
        barrier.wait()
        try:
            attempt()
            outcomes.append("ok")
        except (AppError, SchedulerError) as error:  # the loser's own check may already find it isn't admin
            outcomes.append(error.code)

    threads = [threading.Thread(target=run, args=(attempt,)) for attempt in attempts]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    return sorted(outcomes, key=str)


def test_two_admins_removing_each_other_at_once(acme: Acme) -> None:
    acme.assign(acme.owner_role, "user", str(acme.bob.id))
    state = acme.world.state
    alice, bob = acme.caller(acme.alice), acme.caller(acme.bob)
    outcomes = race(
        lambda: routes_organization.remove_member(acme.bob.id, state, alice),
        lambda: routes_organization.remove_member(acme.alice.id, state, bob),
    )
    assert outcomes[1] == "ok" and outcomes[0] in ("forbidden", "member.last_admin"), outcomes
    left = acme.member_ids() & {acme.alice.id, acme.bob.id}
    assert len(left) == 1
    (kept,) = left
    assert acme.assignments_of(str(kept)) >= 1  # the losing request purged nobody


def test_a_token_made_while_an_admin_adds_its_user_to_a_group(acme: Acme, monkeypatch: pytest.MonkeyPatch) -> None:
    """Making a token locks the user's row, then inserts a row whose key names the organization; adding
    someone to a group locks the organization's row, then inserts a row whose key names the user. The locks must let
    a key's check through (PostgreSQL's `FOR NO KEY UPDATE`), or the two wait on each other: both succeed."""
    world = acme.world
    if world.database.dialect_name != "postgresql":
        pytest.skip("row locks are PostgreSQL's: SQLite has one writer")
    team = acme.group("Team")
    holding, go = threading.Event(), threading.Event()
    errors: dict[str, BaseException] = {}

    def paused(size: int) -> str:  # create_token holds the user's row here, before its insert
        holding.set()
        go.wait(10)
        return real_secrets.token_urlsafe(size)

    monkeypatch.setattr(tokens, "secrets", SimpleNamespace(token_urlsafe=paused))

    def carol_makes_a_token() -> None:
        try:
            with writing(world.database) as s:
                create_token(
                    s,
                    user_id=acme.carol.id,
                    organization_id=acme.id,
                    name="CI",
                    read_only=True,
                    ends_at=None,
                    settings=OrganizationSettings(),
                    clock=world.clock,
                )
        except BaseException as error:
            errors["token"] = error

    real_people = admin_people
    calls: list[int] = []

    def people(s: Any, organization: uuid.UUID, principals: Any) -> Any:  # right after the organization's lock
        if not calls:
            calls.append(1)
            go.set()
            time.sleep(0.5)  # Carol's insert now checks its key against the organization's locked row
        return real_people(s, organization, principals)

    monkeypatch.setattr(routes_organization, "admin_people", people)
    thread = threading.Thread(target=carol_makes_a_token)
    thread.start()
    assert holding.wait(10)
    try:
        body = GroupMembersIn(user_ids=[acme.carol.id])
        routes_organization.set_group_members(team, body, world.state, acme.caller(acme.alice))
    except BaseException as error:
        errors["admin"] = error
    thread.join(20)
    assert errors == {}
    assert acme.members_of(team) == {acme.carol.id}


def test_removing_a_direct_admin_while_the_other_leaves_the_admin_group(acme: Acme) -> None:
    with acme.library(acme.alice) as ss:
        for assignment in ss.role_assignments.list(limit=500).items:
            if assignment.principal.id == str(acme.bob.id):
                ss.role_assignments.delete(assignment.id)
    admins = acme.group("Admins", acme.bob, role=acme.owner_role)
    state = acme.world.state
    alice, bob = acme.caller(acme.alice), acme.caller(acme.bob)
    outcomes = race(
        lambda: routes_organization.remove_member(acme.alice.id, state, bob),
        lambda: routes_organization.set_group_members(admins, GroupMembersIn(user_ids=[]), state, alice),
    )
    assert outcomes[1] == "ok" and outcomes[0] in ("forbidden", "member.last_admin"), outcomes
    alice_admin = acme.alice.id in acme.member_ids()
    bob_admin = acme.bob.id in acme.members_of(admins)
    assert alice_admin != bob_admin
    if alice_admin:
        assert acme.assignments_of(str(acme.alice.id)) == 1


# --- require_2fa (decision 14) ----------------------------------------------------------------------------------------


def require(acme: Acme, value: str) -> None:
    assert acme.call(acme.alice, "PATCH", "/organization", {"require_2fa": value}).status_code == 200


def test_everyone_must_set_up_a_second_factor(acme: Acme) -> None:
    world = acme.world
    acme.world.totp_for(acme.alice)
    acme.world.sessions.pop(acme.alice.id)
    alices = world.sign_in(acme.alice, acme.id)
    require(acme, "everyone")
    carols = world.sign_in(acme.carol, acme.id)
    made = world.call("POST", f"{APP}/me/tokens", {"name": "CI"}, session=carols)
    assert made.status_code == 201, made.text
    token = made.json()["token"]
    world.secrets.secret(token)
    for path in ("/api/v1/workspaces", f"{APP}/organization/people"):
        problem(world.call("GET", path, session=carols, organization=acme.id), 403, "second_factor.setup_required")
        problem(
            world.call("GET", path, headers={"Authorization": f"Bearer {token}"}), 403, "second_factor.setup_required"
        )
    session = world.call("GET", f"{APP}/session", session=carols)
    assert session.status_code == 200 and session.json()["second_factor_required"] is True
    assert (
        world.call("POST", f"{APP}/auth/confirm", {"password": "correct horse battery"}, session=carols).status_code
        == 200
    )
    created = world.call("POST", f"{APP}/organizations", {"name": "Mine"}, session=carols)
    assert created.status_code == 403 and created.json()["code"] == "organization.creation_refused"
    assert world.call("GET", "/api/v1/workspaces", session=alices, organization=acme.id).status_code == 200
    world.totp_for(acme.carol)  # through /me/totp and /me/totp/confirm, which work
    world.sessions.pop(acme.carol.id)
    carols = world.sign_in(acme.carol, acme.id)
    assert world.call("GET", "/api/v1/workspaces", session=carols, organization=acme.id).status_code == 200
    assert world.call("GET", f"{APP}/session", session=carols).json()["second_factor_required"] is False


def test_admins_must_set_up_a_second_factor(acme: Acme) -> None:
    world = acme.world
    world.totp_for(acme.alice)
    world.sessions.pop(acme.alice.id)
    require(acme, "admins")
    bobs = world.sign_in(acme.bob, acme.id)
    carols = world.sign_in(acme.carol, acme.id)
    problem(
        world.call("GET", "/api/v1/workspaces", session=bobs, organization=acme.id), 403, "second_factor.setup_required"
    )
    problem(
        world.call("GET", f"{APP}/organization", session=bobs, organization=acme.id),
        403,
        "second_factor.setup_required",
    )
    assert world.call("GET", f"{APP}/session", session=bobs).json()["second_factor_required"] is True
    assert world.call("GET", "/api/v1/workspaces", session=carols, organization=acme.id).status_code == 200
    assert world.call("GET", f"{APP}/session", session=carols).json()["second_factor_required"] is False
