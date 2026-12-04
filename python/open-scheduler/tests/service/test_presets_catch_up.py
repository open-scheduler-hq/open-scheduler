"""Preset roles catching up (M4 spec §5.2): `Roles.presets()` creates the missing presets and gives each other preset
role the permissions its preset gained since the role was created or last caught up (`preset_permissions`), so a
plugin installed later reaches the presets that name it, and a permission an admin took off never comes back. It asks
`tenant.admin`, tenant-wide, once; never touches the tenant's own roles; and records `role.updated` for each role that
gains a permission."""

import uuid

import pytest
from sqlalchemy import func, select

from open_scheduler.errors import Forbidden
from open_scheduler.hooks import User
from open_scheduler.permissions import PERMISSIONS, PRESETS
from open_scheduler.schemas import Principal, RoleAssignmentIn, RoleIn, RolePatch
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, Role

from ..plugins.notes import NOTES
from .build import workspace
from .test_decide_flows import DecideHooks

SETUP = User(id="setup")
HOLDING = ("member", "planner", "approver", "admin", "owner")  # the presets that include notes.add


def core(db: Database) -> Scheduler:
    """A scheduler without plugins, as the tenant's roles were made."""
    return Scheduler(db, load_entry_points=False)


def with_notes(db: Database, hooks: DecideHooks | None = None) -> Scheduler:
    """The same database once the notes plugin is installed."""
    return Scheduler(db, hooks, plugins=[NOTES], load_entry_points=False)


def last_seq(db: Database) -> int:
    with db.session("acme") as s:
        return s.scalar(select(func.max(Event.seq))) or 0


def events_since(db: Database, seq: int) -> list[tuple[str, uuid.UUID | None]]:
    with db.session("acme") as s:
        rows = s.scalars(select(Event).where(Event.seq > seq).order_by(Event.seq))
        return [(row.type, row.subject_id) for row in rows]


def test_a_tenant_made_without_a_plugin_catches_up(db: Database) -> None:
    with core(db).session("acme", SETUP) as s:
        made = {str(r.preset): r for r in s.roles.presets()}
    seq = last_seq(db)
    with with_notes(db).session("acme", SETUP) as s:
        caught_up = s.roles.presets()
    assert [(r.preset, r.created, r.gained) for r in caught_up] == [
        ("viewer", False, []),
        *[(preset, False, ["notes.add"]) for preset in HOLDING],
    ]
    assert all(r.permissions == [*made[str(r.preset)].permissions, *r.gained] for r in caught_up)
    assert events_since(db, seq) == [("role.updated", made[preset].id) for preset in HOLDING]


def test_a_permission_taken_off_before_or_after_a_catch_up_stays_off(db: Database) -> None:
    with core(db).session("acme", SETUP) as s:
        made = {str(r.preset): r for r in s.roles.presets()}
        s.roles.update(made["member"].id, RolePatch(permissions=["workspace.view"]))  # before: book_own off
    with with_notes(db).session("acme", SETUP) as s:
        first = {str(r.preset): r for r in s.roles.presets()}
        assert (first["member"].permissions, first["member"].gained) == (["workspace.view", "notes.add"], ["notes.add"])
        s.roles.update(made["planner"].id, RolePatch(permissions=list(PRESETS["planner"])))  # after: notes.add off
        again = {str(r.preset): r for r in s.roles.presets()}
    assert again["member"].permissions == ["workspace.view", "notes.add"]
    assert again["planner"].permissions == list(PRESETS["planner"])
    assert [r.gained for r in again.values()] == [[]] * len(PRESETS)


def test_a_permission_taken_off_stays_off_after_its_plugin_is_removed_and_installed_again(db: Database) -> None:
    """`preset_permissions` keeps what a preset ever gave the role, so a catch-up without the plugin doesn't forget
    that the admin took its permission off."""
    with with_notes(db).session("acme", SETUP) as s:
        member = next(r for r in s.roles.presets() if r.preset == "member")
        s.roles.update(member.id, RolePatch(permissions=list(PRESETS["member"])))  # notes.add off
    with core(db).session("acme", SETUP) as s:
        s.roles.presets()  # caught up while notes is gone
    with with_notes(db).session("acme", SETUP) as s:
        back = next(r for r in s.roles.presets() if r.preset == "member")
    assert (back.permissions, back.gained) == (list(PRESETS["member"]), [])


def test_the_tenants_own_roles_are_untouched(db: Database) -> None:
    with core(db).session("acme", SETUP) as s:
        s.roles.presets()
        hr = s.roles.create(RoleIn(name="HR", permissions=["workspace.view"]))
    with with_notes(db).session("acme", SETUP) as s:
        assert all(r.id != hr.id for r in s.roles.presets())
        assert s.roles.get(hr.id) == hr


def test_a_second_call_gains_nothing_and_appends_nothing(db: Database) -> None:
    with core(db).session("acme", SETUP) as s:
        s.roles.presets()
    with with_notes(db).session("acme", SETUP) as s:
        first = s.roles.presets()
        seq = last_seq(db)
        second = s.roles.presets()
    assert [(r.created, r.gained) for r in second] == [(False, [])] * len(PRESETS)
    assert [r.permissions for r in second] == [r.permissions for r in first]
    assert last_seq(db) == seq


def test_a_tenant_admin_without_the_new_permissions_may_catch_up_but_still_not_assign_member(db: Database) -> None:
    """`tenant.admin` is all it takes (M4 spec §5.2): Kim lacks `booking.view_private`, which the owner preset holds,
    and `notes.add`, which the presets gain; Nina isn't a tenant admin. Assigning a role still needs every permission
    of it (`role.assign`), so Kim can no longer assign Member."""
    with core(db).session("acme", SETUP) as s:
        made = {str(r.preset): r for r in s.roles.presets()}
        s.roles.delete(made["owner"].id)  # unassigned: Kim's own role is the tenant's admin role
        keeper = s.roles.create(
            RoleIn(name="Keeper", permissions=["tenant.admin", "workspace.view", "workspace.admin", "booking.book_own"])
        )
        team = workspace(s, "Team")
        for user, role, ws in (("kim", keeper, None), ("nina", made["member"], team.id)):
            principal = Principal(kind="user", id=user)
            s.role_assignments.create(RoleAssignmentIn(role_id=role.id, principal=principal, workspace_id=ws))
    scheduler = with_notes(db, DecideHooks())
    with scheduler.session("acme", User(id="nina")) as nina, pytest.raises(Forbidden):
        nina.roles.presets()
    with scheduler.session("acme", User(id="kim")) as kim:
        caught_up = {str(r.preset): r for r in kim.roles.presets()}
        assert (caught_up["owner"].created, caught_up["owner"].permissions) == (True, [*PERMISSIONS, "notes.add"])
        assert caught_up["member"].gained == ["notes.add"]
        to_mia = RoleAssignmentIn(
            role_id=made["member"].id, principal=Principal(kind="user", id="mia"), workspace_id=team.id
        )
        with pytest.raises(Forbidden):
            kim.role_assignments.create(to_mia)


def test_bootstrap_gives_the_owner_the_plugins_permissions(db: Database) -> None:
    """A tenant's first owner gets them; on an older tenant they're listed as missing until `reset_role`, which also
    keeps a later catch-up from giving back one the tenant takes off again (M4 spec §5.2)."""
    fresh = with_notes(db).bootstrap_owner("fresh", "alice")
    assert (fresh.assignment.role.permissions, fresh.missing) == ([*PERMISSIONS, "notes.add"], ())
    core(db).bootstrap_owner("acme", "alice")
    kept = with_notes(db).bootstrap_owner("acme", "alice")
    assert (kept.restored, kept.missing) == ((), ("notes.add",))
    reset = with_notes(db).bootstrap_owner("acme", "alice", reset_role=True)
    assert (reset.restored, reset.missing) == (("notes.add",), ())
    with db.session("acme") as s:
        stored = s.get(Role, reset.assignment.role.id)
        assert stored is not None and "notes.add" in (stored.preset_permissions or [])
    with with_notes(db).session("acme", SETUP) as s:
        s.roles.update(reset.assignment.role.id, RolePatch(permissions=list(PERMISSIONS)))  # notes.add off again
        owner = next(r for r in s.roles.presets() if r.preset == "owner")
    assert (owner.permissions, owner.gained) == (list(PERMISSIONS), [])
