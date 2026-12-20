"""An invited employee gets the products' default roles (M10 spec §2.1, §4.2): `Scheduler.give_default_roles`
assigns, without asking any hook, each active product's default role for the kind: its workspace part in the
product's workspace, its organization part tenant-wide; again, it changes nothing."""

import uuid

import pytest
from sqlalchemy import select

from open_scheduler.plugins import DefaultRoles
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from ..plugins.product_plugin import Shelf
from .conftest import ALICE

DESK = "shelf.desk"


def scheduler(db: Database, plugin: Shelf | None = None) -> Scheduler:
    return Scheduler(db, None, plugins=[plugin or Shelf(default_roles=DefaultRoles(invited="keeper"))],
                     load_entry_points=False)  # fmt: skip


def activate(db: Database, plugin: Shelf | None = None) -> uuid.UUID:
    with scheduler(db, plugin).session("acme", ALICE) as s:
        return s.products.activate(DESK, {"rows": ["North"]}).workspace.id


def assignments(db: Database, user: str) -> set[tuple[str, uuid.UUID | None]]:
    with scheduler(db).session("acme", ALICE) as s:
        roles = {role.id: role.external_id or "" for role in s.roles.list().items}
        return {
            (roles[found.role_id], found.workspace_id)
            for found in s.role_assignments.list().items
            if found.principal.id == user
        }


def assignment_events(db: Database) -> list[Event]:
    with db.session("acme") as s:
        return list(s.scalars(select(Event).where(Event.type == "role_assignment.created").order_by(Event.seq)))


def test_an_invited_employee_gets_the_products_default_roles(db: Database) -> None:
    workspace = activate(db)
    before = len(assignment_events(db))
    given = scheduler(db).give_default_roles("acme", "u1", "invited", actor="hr")
    assert len(given) == 2
    assert assignments(db, "u1") == {
        (f"product:{DESK}:keeper", workspace),
        (f"product:{DESK}:keeper:organization", None),
    }
    made = assignment_events(db)[before:]
    assert [event.actor for event in made] == ["hr", "hr"]


def test_giving_again_changes_nothing(db: Database) -> None:
    activate(db)
    first = scheduler(db).give_default_roles("acme", "u1", "invited", actor="hr")
    before = len(assignment_events(db))
    assert scheduler(db).give_default_roles("acme", "u1", "invited", actor="hr") == first
    assert len(assignment_events(db)) == before


def test_a_product_not_added_gives_nothing(db: Database) -> None:
    assert scheduler(db).give_default_roles("acme", "u1", "invited", actor="hr") == []


def test_external_without_a_default_gives_nothing(db: Database) -> None:
    activate(db)
    assert scheduler(db).give_default_roles("acme", "u1", "external", actor="hr") == []


def test_a_role_deleted_meanwhile_is_left_out(db: Database) -> None:
    activate(db)
    with scheduler(db).session("acme", ALICE) as s:
        [part] = [role for role in s.roles.list().items if role.external_id == f"product:{DESK}:keeper"]
        s.roles.delete(part.id)
    scheduler(db).give_default_roles("acme", "u1", "invited", actor="hr")
    assert assignments(db, "u1") == {(f"product:{DESK}:keeper:organization", None)}


def test_a_reserved_user_id_is_refused(db: Database) -> None:
    activate(db)
    with pytest.raises(ValueError, match="reserved"):
        scheduler(db).give_default_roles("acme", "plugin:x", "invited", actor="hr")
