"""Roles may hold `booking_type.manage:<kind>` (M10 spec §3.6), given only by those who hold it."""

import pytest

from open_scheduler.errors import Forbidden, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.schemas import Principal, RoleAssignmentIn, RoleIn
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from .build import problems, workspace
from .targeted import Recording

SETUP = User(id="setup")
COURSE_MANAGERS = ["workspace.view", "booking_type.manage:course"]


def test_a_role_may_hold_a_kind_scoped_permission(db: Database) -> None:
    with Scheduler(db, load_entry_points=False).session("acme", SETUP) as s:
        made = s.roles.create(RoleIn(name="Course managers", permissions=COURSE_MANAGERS))
        assert s.roles.get(made.id).permissions == COURSE_MANAGERS
        for bad in ("booking_type.manage:", "booking_type.manage:Course", "booking_type.manage:a b"):
            with pytest.raises(ValidationFailed) as refused:
                s.roles.create(RoleIn(name="Bad", permissions=["workspace.view", bad]))
            assert [p[:2] for p in problems(refused.value)] == [("value.invalid", ("permissions", 1))]
        too_long = "booking_type.manage:" + "a" * 41
        with pytest.raises(ValidationFailed) as refused:
            s.roles.create(RoleIn(name="Bad", permissions=[too_long]))
        assert [p[:2] for p in problems(refused.value)] == [("value.invalid", ("permissions", 0))]
        with pytest.raises(ValidationFailed) as twice:
            s.roles.create(RoleIn(name="Twice", permissions=[*COURSE_MANAGERS, "booking_type.manage:course"]))
        assert problems(twice.value) == [("value.invalid", ("permissions", 2), {"reason": "duplicate"})]


def test_a_kind_scoped_role_is_given_only_by_holders(db: Database) -> None:
    with Scheduler(db, load_entry_points=False).session("acme", SETUP) as s:
        ws = workspace(s)
        presets = {str(r.preset): r for r in s.roles.presets()}
        trips = s.roles.create(RoleIn(name="Trip managers", permissions=["workspace.view", "booking_type.manage:trip"]))
        courses = s.roles.create(RoleIn(name="Course managers", permissions=COURSE_MANAGERS))
        for role, user in ((presets["admin"], "pat"), (trips, "mia")):
            s.role_assignments.create(
                RoleAssignmentIn(role_id=role.id, principal=Principal(kind="user", id=user), workspace_id=ws.id)
            )
    giving = RoleAssignmentIn(role_id=courses.id, principal=Principal(kind="user", id="ann"), workspace_id=ws.id)
    scheduler = Scheduler(db, Recording(), load_entry_points=False)
    with scheduler.session("acme", User(id="mia")) as mia:
        with pytest.raises(Forbidden):
            mia.roles.create(RoleIn(name="Mine", permissions=COURSE_MANAGERS))
        with pytest.raises(Forbidden):
            mia.role_assignments.create(giving)
    with scheduler.session("acme", User(id="pat")) as pat:
        given = pat.role_assignments.create(giving)
    assert given.role.permissions == COURSE_MANAGERS
