"""Plugins' permissions and actions (M4 spec §5.1, §5.3), through the test plugin `notes`: roles hold the active
plugins' permissions beside the core's, and keep those of a plugin that is no longer active, inert; the presets include
the permissions that name them; a plugin's action is answered by its rule, which the service puts on the check, with the
booking's facts as for `booking.*`."""

from collections.abc import Callable, Iterator
from dataclasses import dataclass

import pytest
from starlette.requests import Request

from open_scheduler.errors import Forbidden, ValidationFailed
from open_scheduler.hooks import ACTIONS, AuthCheck, BookingFacts, User
from open_scheduler.permissions import CORE_MODEL, PERMISSIONS, PRESETS, RoleModel, decide
from open_scheduler.plugins import Permission
from open_scheduler.schemas import (
    BookingDraft,
    BookingOut,
    BookingTypeOut,
    Principal,
    ResourceOut,
    RoleAssignmentIn,
    RoleIn,
    RoleOut,
    RolePatch,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from ..plugins.notes import NOTES
from ..plugins.notes.rules import may_add
from .build import at, book, booking_type, place, problems, resource, resource_type, workspace
from .series_build import repeat

SETUP = User(id="setup")
WITH_NOTES = [*PERMISSIONS, "notes.add"]


class Recording:
    """A host that records each check and answers it with `answer` (by default `decide()`)."""

    def __init__(self, answer: Callable[[AuthCheck], bool] = decide) -> None:
        self.answer = answer
        self.checks: list[AuthCheck] = []

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        self.checks.append(check)
        return self.answer(check)


@dataclass
class Team:
    ws: WorkspaceOut
    bob: ResourceOut  # the user bob
    meeting: BookingTypeOut  # public
    sick: BookingTypeOut  # private
    meeting_of_bob: BookingOut  # public, for bob
    sick_bob: BookingOut  # private, for bob


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    """A session with notes and without hooks, where everything is allowed: how a host's setup code works."""
    with Scheduler(db, plugins=[NOTES], load_entry_points=False).session("acme", SETUP) as session:
        yield session


@pytest.fixture
def team(setup: SchedulerSession) -> Team:
    """In the workspace, Vera is a viewer and Mia a member; Bob is a person with a public and a private booking."""
    presets = {str(r.preset): r for r in setup.roles.presets()}
    ws = workspace(setup, "Team")
    bob = resource(setup, "Bob", type_=resource_type(setup, "Person"), user_id="bob")
    place(setup, ws, bob)
    meeting = booking_type(setup, ws, "Meeting")
    sick = booking_type(setup, ws, "Sick leave", privacy="private", private_label="Absent")
    for user, preset in (("vera", "viewer"), ("mia", "member")):
        assign(setup, presets[preset], user, ws)
    return Team(
        ws, bob, meeting, sick, book(setup, meeting, at(9), at(10), bob), book(setup, sick, at(11), at(12), bob)
    )


def assign(s: SchedulerSession, role: RoleOut, user: str, ws: WorkspaceOut) -> None:
    s.role_assignments.create(
        RoleAssignmentIn(role_id=role.id, principal=Principal(kind="user", id=user), workspace_id=ws.id)
    )


# --- the role model ---------------------------------------------------------------------------------------------------


def test_the_role_model_lists_the_cores_permissions_then_the_plugins_by_plugin_name() -> None:
    model = RoleModel.with_plugins(
        [
            ("zeta", Permission("zeta.read", presets=("viewer",))),
            ("alpha", Permission("alpha.write", presets=("admin", "member", "owner"))),
            ("alpha", Permission("alpha.audit")),
        ]
    )
    assert model.permissions == (*PERMISSIONS, "alpha.write", "alpha.audit", "zeta.read")
    assert model.presets == {
        "viewer": (*PRESETS["viewer"], "zeta.read"),
        "member": (*PRESETS["member"], "alpha.write"),
        "planner": PRESETS["planner"],
        "approver": PRESETS["approver"],
        "admin": (*PRESETS["admin"], "alpha.write"),
        "owner": model.permissions,  # every permission, each once
    }
    assert model.plugin_of == {"alpha.write": "alpha", "alpha.audit": "alpha", "zeta.read": "zeta"}
    assert (CORE_MODEL.permissions, CORE_MODEL.presets, CORE_MODEL.plugin_of) == (PERMISSIONS, PRESETS, {})


def test_a_scheduler_has_the_role_model_of_its_plugins(db: Database) -> None:
    assert Scheduler(db, load_entry_points=False).plugins.role_model == CORE_MODEL
    model = Scheduler(db, plugins=[NOTES], load_entry_points=False).plugins.role_model
    assert (model.permissions, model.plugin_of) == (tuple(WITH_NOTES), {"notes.add": "notes"})


# --- roles hold plugins' permissions --------------------------------------------------------------------------------


def test_a_role_accepts_a_plugins_permission_only_while_the_plugin_is_active(
    db: Database, setup: SchedulerSession
) -> None:
    scribe = setup.roles.create(RoleIn(name="Scribe", permissions=["workspace.view", "notes.add"]))
    assert scribe.permissions == ["workspace.view", "notes.add"]
    with pytest.raises(ValidationFailed) as unknown:
        setup.roles.create(RoleIn(name="Pilot", permissions=["notes.fly"]))
    assert problems(unknown.value) == [("value.invalid", ("permissions", 0), {"allowed": WITH_NOTES})]
    with Scheduler(db, load_entry_points=False).session("acme", SETUP) as s, pytest.raises(ValidationFailed) as refused:
        s.roles.create(RoleIn(name="Other scribe", permissions=["workspace.view", "notes.add"]))
    assert problems(refused.value) == [("value.invalid", ("permissions", 1), {"allowed": list(PERMISSIONS)})]


def test_a_role_keeps_the_permission_of_a_plugin_no_longer_active_but_writing_it_back_is_refused(
    db: Database, setup: SchedulerSession
) -> None:
    scribe = setup.roles.create(RoleIn(name="Scribe", permissions=["workspace.view", "notes.add"]))
    with Scheduler(db, load_entry_points=False).session("acme", SETUP) as s:
        assert s.roles.get(scribe.id).permissions == ["workspace.view", "notes.add"]  # kept, inert
        assert s.roles.update(scribe.id, RolePatch(name="Writer")).permissions == ["workspace.view", "notes.add"]
        with pytest.raises(ValidationFailed) as refused:
            s.roles.update(scribe.id, RolePatch(permissions=["workspace.view", "notes.add"]))
        assert problems(refused.value) == [("value.invalid", ("permissions", 1), {"allowed": list(PERMISSIONS)})]
        assert s.roles.update(scribe.id, RolePatch(permissions=["workspace.view"])).permissions == ["workspace.view"]


def test_presets_made_with_a_plugin_hold_its_permission_where_it_says(setup: SchedulerSession) -> None:
    presets = {str(role.preset): role.permissions for role in setup.roles.presets()}
    assert presets == {
        "viewer": list(PRESETS["viewer"]),
        **{preset: [*PRESETS[preset], "notes.add"] for preset in ("member", "planner", "approver", "admin")},
        "owner": WITH_NOTES,
    }


# --- plugins' actions ---------------------------------------------------------------------------------------------


def a_check(action: str, *, rule: Callable[[AuthCheck], bool] | None = None, held: tuple[str, ...] = ()) -> AuthCheck:
    return AuthCheck("acme", User(id="mia"), action, None, permissions=frozenset(held), plugin_rule=rule)


def test_decide_answers_a_plugins_action_with_its_rule_and_a_core_action_never() -> None:
    asked: list[str] = []

    def rule(check: AuthCheck) -> bool:
        asked.append(check.action)
        return "notes.add" in check.permissions

    assert decide(a_check("notes.add", rule=rule, held=("notes.add",)))
    assert not decide(a_check("notes.add", rule=rule))
    assert not decide(a_check("notes.add"))  # without its rule, an action the model doesn't know
    assert asked == ["notes.add", "notes.add"]
    for action in ("tenant.admin", "workspace.view", "booking.view", "role.write"):  # nothing held
        assert not decide(a_check(action, rule=lambda check: True))


def test_the_hosts_authorize_gets_the_plugins_rule_and_the_bookings_facts(db: Database, team: Team) -> None:
    """With a booking, a draft or a series, the check carries its facts, as `booking.*` checks do (M4 spec §5.3)."""
    hooks = Recording(answer=lambda check: True)
    with Scheduler(db, hooks=hooks, plugins=[NOTES], load_entry_points=False).session("acme", User(id="bob")) as s:
        series = repeat(s, team.meeting, at(13), at(14), team.bob)
        s.authorize("notes.add", team.meeting_of_bob)
        s.authorize("notes.add", BookingDraft.model_validate(team.sick_bob.model_dump()))
        s.authorize("notes.add", series)
        s.authorize("notes.add", workspace_id=team.ws.id)
    public, private = BookingFacts(own=True, involved=True), BookingFacts(own=True, involved=True, private=True)
    asked = [
        (c.target is None, c.workspace_id, c.booking, c.plugin_rule) for c in hooks.checks if c.action == "notes.add"
    ]
    assert asked == [
        (False, team.ws.id, public, may_add),
        (False, team.ws.id, private, may_add),
        (False, team.ws.id, public, may_add),
        (True, team.ws.id, None, may_add),
    ]
    core = [c for c in hooks.checks if c.action != "notes.add"]
    assert core and all(c.action in ACTIONS and c.plugin_rule is None for c in core)  # creating the series asked them


def test_a_host_using_decide_answers_the_notes_action_with_its_rule(db: Database, team: Team) -> None:
    """`notes.add`: the permission (member, not viewer), and the booking in view (not someone else's private one)."""
    scheduler = Scheduler(db, hooks=Recording(), plugins=[NOTES], load_entry_points=False)
    with scheduler.session("acme", User(id="mia")) as mia:
        mia.authorize("notes.add", team.meeting_of_bob)
        with pytest.raises(Forbidden):
            mia.authorize("notes.add", team.sick_bob)
    with scheduler.session("acme", User(id="vera")) as vera, pytest.raises(Forbidden):
        vera.authorize("notes.add", team.meeting_of_bob)


def test_a_host_refusing_actions_it_does_not_know_refuses_a_plugins(db: Database, team: Team) -> None:
    """M4 spec §5.3: a host with its own `authorize` answers plugins' actions itself; refusing what it doesn't know
    stays safe."""
    hooks = Recording(answer=lambda check: check.action in ACTIONS and decide(check))
    with Scheduler(db, hooks=hooks, plugins=[NOTES], load_entry_points=False).session("acme", User(id="mia")) as mia:
        assert mia.bookings.get(team.meeting_of_bob.id).id == team.meeting_of_bob.id
        with pytest.raises(Forbidden):
            mia.authorize("notes.add", team.meeting_of_bob)
