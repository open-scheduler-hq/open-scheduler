"""Finding and naming users and groups (M8 spec §2.1): the host's `PrincipalSearch`, the service that asks it, and the
names reads give for `principals` values."""

import logging
import uuid
from collections.abc import Callable, Collection, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Literal

import pytest
from sqlalchemy import update

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import Forbidden, Unsupported, ValidationFailed
from open_scheduler.hooks import AuthCheck, FoundPrincipal, PrincipalSearch, User
from open_scheduler.schemas import GroupOut, NamedPrincipalOut, UserOut
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Resource

from .build import at, place, resource, resource_type, workspace
from .conftest import ALICE

PEOPLE = {
    "acme": {"users": {"u1": "Alice Adams", "u2": "Bob Brown", "alice": "Alice"}, "groups": {"g1": "Imaging"}},
    "beta": {"users": {"b1": "Beta Person"}, "groups": {"g9": "Beta group"}},
}


@dataclass
class DirectoryHooks:
    """Hooks with `get_user` and `PrincipalSearch` over `PEOPLE`; `policy` answers `authorize`."""

    policy: Callable[[AuthCheck], bool] = lambda check: True
    answer: Callable[[str, str], Sequence[object]] | None = None  # replaces the search's answer
    asked: list[tuple[str, str]] = field(default_factory=list[tuple[str, str]])

    def get_tenant_id(self, request: object) -> str:
        raise NotImplementedError

    def get_current_user(self, request: object) -> User | None:
        raise NotImplementedError

    def authorize(self, check: AuthCheck) -> bool:
        return self.policy(check)

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        name = PEOPLE.get(tenant_id, {}).get("users", {}).get(user_id)
        return None if name is None else User(id=user_id, display_name=name)

    def search_principals(
        self, tenant_id: str, query: str, kinds: Collection[str], limit: int
    ) -> Sequence[FoundPrincipal]:
        self.asked.append((tenant_id, query))
        if self.answer is not None:
            return self.answer(tenant_id, query)  # type: ignore[return-value]  # the host's wrong answers, on purpose
        people = PEOPLE.get(tenant_id, {"users": {}, "groups": {}})
        tables: list[tuple[Literal["user", "group"], dict[str, str]]] = [
            ("user", people["users"]),
            ("group", people["groups"]),
        ]
        found = [
            FoundPrincipal(kind, id, name)
            for kind, table in tables
            if kind in kinds
            for id, name in table.items()
            if query.casefold() in name.casefold()
        ]
        return found[:limit]

    def get_groups(self, tenant_id: str, ids: Collection[str]) -> Mapping[str, str]:
        groups = PEOPLE.get(tenant_id, {}).get("groups", {})
        return {id: groups[id] for id in ids if id in groups}


@pytest.fixture
def hooks() -> DirectoryHooks:
    return DirectoryHooks()


@pytest.fixture
def scheduler(db: Database, hooks: DirectoryHooks) -> Scheduler:
    return Scheduler(db, hooks, load_entry_points=False)


@pytest.fixture
def s(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("acme", ALICE) as session:
        yield session


def test_the_hooks_satisfy_the_protocol(hooks: DirectoryHooks) -> None:
    assert isinstance(hooks, PrincipalSearch)


def test_search_answers_the_hooks_matches(s: SchedulerSession) -> None:
    assert s.principal_directory.search("al", kinds=["user"]) == [
        NamedPrincipalOut(kind="user", id="u1", name="Alice Adams", known=True),
        NamedPrincipalOut(kind="user", id="alice", name="Alice", known=True),
    ]
    assert s.principal_directory.search("imag") == [
        NamedPrincipalOut(kind="group", id="g1", name="Imaging", known=True)
    ]


def test_search_takes_at_most_twenty(s: SchedulerSession, hooks: DirectoryHooks) -> None:
    hooks.answer = lambda tenant, query: [FoundPrincipal("user", f"u{i}", f"Al {i}") for i in range(30)]
    assert len(s.principal_directory.search("al", limit=50)) == 20


@pytest.mark.parametrize("query", ["a", " a ", "x" * 101])
def test_search_refuses_a_short_or_long_query(s: SchedulerSession, query: str) -> None:
    with pytest.raises(ValidationFailed) as error:
        s.principal_directory.search(query)
    assert [(i.code, i.path) for i in error.value.issues] == [("value.invalid", ("query",))]


def _admin_nowhere(check: AuthCheck) -> bool:
    return check.action != "principals.search"


def test_search_needs_an_admin(scheduler: Scheduler, hooks: DirectoryHooks) -> None:
    with scheduler.session("acme", ALICE) as admin:
        workspace(admin)
    hooks.policy = _admin_nowhere
    with scheduler.session("acme", ALICE) as session, pytest.raises(Forbidden):
        session.principal_directory.search("al")
    with scheduler.session("acme", ALICE) as session, pytest.raises(Forbidden):
        session.principal_directory.name(["user:u1"])


def test_a_workspace_admin_by_the_hosts_authorize_may_search(scheduler: Scheduler, hooks: DirectoryHooks) -> None:
    with scheduler.session("acme", ALICE) as admin:
        lab = workspace(admin, "Lab")
        workspace(admin, "Office")
    # no role assignment at all: the host's authorize alone makes Alice the Lab's admin
    hooks.policy = lambda check: (
        check.action != "tenant.admin" and (check.action != "principals.search" or check.workspace_id == lab.id)
    )
    with scheduler.session("acme", ALICE) as session:
        assert [p.id for p in session.principal_directory.search("bob")] == ["u2"]


def test_principals_search_is_asked_tenant_wide_then_per_workspace(scheduler: Scheduler, hooks: DirectoryHooks) -> None:
    """M10 spec §3.1: `principals.search`, with no target, first tenant-wide, then with each workspace."""
    with scheduler.session("acme", ALICE) as admin:
        lab = workspace(admin, "Lab")
        workspace(admin, "Office")
    asked: list[tuple[str, uuid.UUID | None]] = []

    def policy(check: AuthCheck) -> bool:
        asked.append((check.action, check.workspace_id))
        return check.action == "principals.search" and check.workspace_id == lab.id

    hooks.policy = policy
    with scheduler.session("acme", ALICE) as session:
        session.principal_directory.search("bob")
    searches = [a for a in asked if a[0] == "principals.search"]
    assert searches[0] == ("principals.search", None)
    assert ("principals.search", lab.id) in searches
    assert all(action != "workspace.admin" for action, _ in asked)


def test_without_the_hook_both_modes_are_unsupported(db: Database) -> None:
    with Scheduler(db, load_entry_points=False).session("acme", ALICE) as session:
        with pytest.raises(Unsupported) as searching:
            session.principal_directory.search("al")
        with pytest.raises(Unsupported) as naming:
            session.principal_directory.name(["user:u1"])
    assert searching.value.code == naming.value.code == "principals.unsupported"
    assert searching.value.status == 501


def test_name_names_users_and_groups_and_keeps_unknown_ids(s: SchedulerSession) -> None:
    assert s.principal_directory.name(["user:u1", "group:g1", "user:zed", "group:nope"]) == [
        NamedPrincipalOut(kind="user", id="u1", name="Alice Adams", known=True),
        NamedPrincipalOut(kind="group", id="g1", name="Imaging", known=True),
        NamedPrincipalOut(kind="user", id="zed", name="zed", known=False),
        NamedPrincipalOut(kind="group", id="nope", name="nope", known=False),
    ]


@pytest.mark.parametrize("keys", [["x"], ["role:admin"], ["user:"], [f"user:u{i}" for i in range(51)]])
def test_name_refuses_bad_keys_and_too_many(s: SchedulerSession, keys: list[str]) -> None:
    with pytest.raises(ValidationFailed) as error:
        s.principal_directory.name(keys)
    assert error.value.issues[0].path[0] == "principal"


def test_a_hosts_wrong_answers_are_ignored_and_logged(
    s: SchedulerSession, hooks: DirectoryHooks, caplog: pytest.LogCaptureFixture
) -> None:
    hooks.answer = lambda tenant, query: [
        FoundPrincipal("group", "g1", "Imaging"),  # a kind not asked for
        FoundPrincipal("user", "u1", 7),  # type: ignore[arg-type]  # not a name
        "u2",
        FoundPrincipal("user", "u2", "Bob Brown"),
    ]
    with caplog.at_level(logging.ERROR):
        found = s.principal_directory.search("bo", kinds=["user"])
    assert found == [NamedPrincipalOut(kind="user", id="u2", name="Bob Brown", known=True)]
    assert caplog.text.count("search_principals") == 3


def test_another_tenants_group_isnt_named(scheduler: Scheduler, hooks: DirectoryHooks) -> None:
    with scheduler.session("beta", User(id="b1")) as session:
        assert session.principal_directory.name(["group:g1"]) == [
            NamedPrincipalOut(kind="group", id="g1", name="g1", known=False)
        ]
        assert [p.id for p in session.principal_directory.search("al")] == []
    assert hooks.asked == [("beta", "al")]


# --- names in reads -----------------------------------------------------------------------------------------------

QUALIFIED = FieldDef(key="qualified", label="Qualified", type=FieldType.PRINCIPALS)
SECRET = FieldDef(key="secret", label="Secret", type=FieldType.PRINCIPALS, private=True)
VALUE = [{"kind": "user", "id": "u1"}, {"kind": "group", "id": "g1"}, {"kind": "user", "id": "zed"}]


def test_the_timeline_names_principals(s: SchedulerSession) -> None:
    ws = workspace(s)
    kind = resource_type(s, "Microscope", field_defs=[QUALIFIED])
    place(s, ws, resource(s, "Scope", type_=kind, fields={"qualified": VALUE}))
    view = s.timeline(ws.id, start=at(0), end=at(23))
    assert view.users == [UserOut(id="u1", display_name="Alice Adams")]  # zed is unknown: its id shows
    assert view.groups == [GroupOut(id="g1", name="Imaging")]


def test_a_private_principals_field_the_reader_cant_see_names_nobody(
    scheduler: Scheduler, hooks: DirectoryHooks
) -> None:
    with scheduler.session("acme", ALICE) as admin:
        ws = workspace(admin)
        kind = resource_type(admin, "Microscope", field_defs=[SECRET])
        place(admin, ws, resource(admin, "Scope", type_=kind, fields={"secret": VALUE}))
    hooks.policy = lambda check: check.action != "resource.view_private"
    with scheduler.session("acme", ALICE) as session:
        view = session.timeline(ws.id, start=at(0), end=at(23))
    assert view.users == [] and view.groups == []


def test_unknown_principal_is_named_by_id(s: SchedulerSession) -> None:
    ws = workspace(s)
    kind = resource_type(s, "Microscope", field_defs=[QUALIFIED])
    place(s, ws, resource(s, "Scope", type_=kind, fields={"qualified": [{"kind": "user", "id": "zed"}]}))
    view = s.timeline(ws.id, start=at(0), end=at(23))
    assert view.users == [] and view.groups == []  # a UI shows the id
    assert view.resources[0].fields == {"qualified": [{"kind": "user", "id": "zed"}]}
    assert s.principal_directory.name(["user:zed"])[0].known is False


def test_a_wrong_shaped_value_is_shown_as_stored_and_names_nothing(scheduler: Scheduler, db: Database) -> None:
    with scheduler.session("acme", ALICE) as admin:
        ws = workspace(admin)
        kind = resource_type(admin, "Microscope", field_defs=[QUALIFIED])
        scope = resource(admin, "Scope", type_=kind)
        place(admin, ws, scope)
    with db.session("acme") as raw:  # as no allowed change can leave it: an older version, or the database edited
        raw.execute(update(Resource).where(Resource.id == scope.id).values(fields={"qualified": "u1"}))
        raw.commit()
    with scheduler.session("acme", ALICE) as session:
        view = session.timeline(ws.id, start=at(0), end=at(23))
    assert view.resources[0].fields == {"qualified": "u1"}
    assert view.users == [] and view.groups == []


def test_resources_list_names_principals_on_request(s: SchedulerSession) -> None:
    kind = resource_type(s, "Microscope", field_defs=[QUALIFIED])
    resource(s, "Scope", type_=kind, fields={"qualified": VALUE})
    plain = s.resources.list()
    assert plain.users is None and plain.groups is None
    page = s.resources.list(include=["users"])
    assert page.users == [UserOut(id="u1", display_name="Alice Adams")]
    assert page.groups == [GroupOut(id="g1", name="Imaging")]
