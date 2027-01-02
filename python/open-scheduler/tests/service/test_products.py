"""Activating a product (M10 spec §2.3): one write applies its template, gives the workspace its product and the
external id `product:<id>`, makes its roles and runs its `setup` with the checked answers; a second activation finds
the workspace and changes nothing; a product's roles are given only in their scope (§3.2)."""

import dataclasses
import threading
import uuid
from collections.abc import Iterator, Mapping
from typing import Any

import pytest

from open_scheduler.errors import Forbidden, NotFound, ProductActive, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.permissions import PRESETS
from open_scheduler.plugins import Product, WizardQuestion, hookimpl
from open_scheduler.schemas import Principal, RoleAssignmentIn, RoleIn, WorkspaceIn, WorkspaceOut
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from ..plugins.product_plugin import MESSAGES, SETUP_CALLS, Shelf
from .build import problems
from .conftest import ALICE
from .targeted import Recording

DESK = "shelf.desk"


@pytest.fixture(autouse=True)
def no_calls() -> Iterator[None]:
    SETUP_CALLS.clear()
    yield
    SETUP_CALLS.clear()


def session(
    db: Database, plugin: object | None = None, hooks: Any = None, tenant: str = "acme", locale: str = "en"
) -> SchedulerSession:
    plugins = [plugin if plugin is not None else Shelf()]
    host = Scheduler(db, hooks, plugins=plugins, load_entry_points=False, locale=locale)
    return host.session(tenant, ALICE).__enter__()


@pytest.fixture
def shelf(db: Database) -> SchedulerSession:
    return session(db)


def resource_names(s: SchedulerSession) -> list[str]:
    return sorted(r.name for r in s.resources.list().items)


def product_roles(s: SchedulerSession) -> dict[str, list[str]]:
    return {r.name: sorted(r.permissions) for r in s.roles.list().items if (r.external_id or "").startswith("product:")}


def test_activation_makes_the_workspace_roles_and_runs_setup(shelf: SchedulerSession) -> None:
    out = shelf.products.activate(DESK, {"rows": ["North", "South"]})
    assert out.created
    assert (out.workspace.product, out.workspace.external_id, out.workspace.name) == (
        DESK,
        "product:shelf.desk",
        "Desks",
    )
    assert resource_names(shelf) == ["Desk A", "Desk North", "Desk South"]
    assert SETUP_CALLS == [{"rows": ["North", "South"], "opens": "08:00", "start_month": 1, "size": "small"}]
    roles = product_roles(shelf)
    assert set(roles) == {"Keeper", "Keeper (organization-wide)", "Viewer"}
    assert roles["Viewer"] == ["workspace.view"]
    assert roles["Keeper (organization-wide)"] == ["workspace.view"]
    assert roles["Keeper"] == sorted(PRESETS["admin"])
    assert set(out.roles) == {"keeper", "keeper:organization", "viewer"}
    assert shelf.products.workspace_of(DESK) == shelf.workspaces.get(out.workspace.id)


def test_activating_again_changes_nothing(shelf: SchedulerSession) -> None:
    first = shelf.products.activate(DESK, {"rows": ["North"]})
    again = shelf.products.activate(DESK, {"rows": ["West"]})
    assert (again.created, again.workspace.id, again.roles) == (False, first.workspace.id, first.roles)
    assert len(SETUP_CALLS) == 1 and resource_names(shelf) == ["Desk A", "Desk North"]


def test_a_failing_setup_leaves_nothing(db: Database) -> None:
    def broken(s: SchedulerSession, workspace: WorkspaceOut, answers: Mapping[str, Any]) -> None:
        s.resources.list()
        raise RuntimeError("setup broke")

    s = session(db, Shelf(setup=broken))
    with pytest.raises(RuntimeError, match="setup broke"):
        s.products.activate(DESK, {})
    assert s.products.workspace_of(DESK) is None
    assert s.workspaces.list().items == [] and product_roles(s) == {} and resource_names(s) == []


@pytest.mark.parametrize(
    ("answers", "code", "key"),
    [
        ({"zzz": 1}, "value.unknown", "zzz"),
        ({"start_month": 13}, "value.invalid", "start_month"),
        ({"rows": ["North", " "]}, "value.invalid", "rows"),
        ({"rows": ["No\x00rth"]}, "value.invalid", "rows"),
        ({"opens": "24:00"}, "value.invalid", "opens"),
        ({"size": "huge"}, "value.invalid", "size"),
        ({"seats": True}, "value.invalid", "seats"),
    ],
)
def test_answers_are_checked_first(shelf: SchedulerSession, answers: dict[str, Any], code: str, key: str) -> None:
    with pytest.raises(ValidationFailed) as refused:
        shelf.products.activate(DESK, answers)
    assert [(c, p) for c, p, _ in problems(refused.value)] == [(code, ("answers", key))]
    assert shelf.workspaces.list().items == [] and SETUP_CALLS == []


def test_a_required_answer_without_a_default_is_needed(db: Database) -> None:
    s = session(db, Shelf(wizard=(WizardQuestion("title", "text", "shelf.q.rows"),)))
    with pytest.raises(ValidationFailed) as refused:
        s.products.activate(DESK, {})
    assert [(c, p) for c, p, _ in problems(refused.value)] == [("value.required", ("answers", "title"))]


def test_activation_needs_tenant_admin(db: Database) -> None:
    s = session(db, hooks=Recording(lambda check: check.action != "tenant.admin"))
    with pytest.raises(Forbidden):
        s.products.activate(DESK, {})
    assert SETUP_CALLS == []


def test_a_taken_role_name_gets_the_products_name(shelf: SchedulerSession) -> None:
    shelf.roles.create(RoleIn(name="Keeper", permissions=["workspace.view"]))
    shelf.products.activate(DESK, {})
    assert {"Keeper (Desks)", "Keeper (organization-wide)", "Viewer"} <= set(product_roles(shelf))


def test_a_template_parameter_comes_from_the_answers_or_the_host(db: Database) -> None:
    s = session(db)
    s.products.activate(DESK, {"seats": 5}, parameters={"seats": 3})
    assert [r.capacity for r in s.resources.list().items if r.name == "Desk A"] == [5]
    other = session(db, tenant="globex")
    other.products.activate(DESK, {}, parameters={"seats": 3})
    assert [r.capacity for r in other.resources.list().items if r.name == "Desk A"] == [3]


def test_an_unknown_product_is_404(shelf: SchedulerSession) -> None:
    with pytest.raises(NotFound):
        shelf.products.activate("shelf.nowhere", {})


def test_remove_deletes_the_workspace_and_keeps_the_roles(db: Database) -> None:
    gone: list[uuid.UUID] = []

    def teardown(_: SchedulerSession, workspace: WorkspaceOut) -> None:
        gone.append(workspace.id)

    s = session(db, Shelf(teardown=teardown))
    made = s.products.activate(DESK, {})
    s.products.remove(DESK)
    assert gone == [made.workspace.id] and s.products.workspace_of(DESK) is None
    assert len(product_roles(s)) == 3
    with pytest.raises(NotFound):
        s.products.remove(DESK)


def test_activating_again_after_a_remove_finds_the_templates_tenant_wide_records(shelf: SchedulerSession) -> None:
    shelf.products.activate(DESK, {"rows": []})
    shelf.products.remove(DESK)
    again = shelf.products.activate(DESK, {"rows": []})
    assert again.created and resource_names(shelf) == ["Desk A"]


def test_remove_works_when_the_plugin_is_gone(db: Database) -> None:
    session(db).products.activate(DESK, {})
    plain = Scheduler(db, load_entry_points=False).session("acme", ALICE).__enter__()
    plain.products.remove(DESK)
    assert plain.workspaces.list().items == []


def test_products_keep_the_order_their_plugin_declares_them_in(db: Database) -> None:
    class Two(Shelf):
        @hookimpl
        def products(self) -> list[Product]:
            return [dataclasses.replace(self.product, id="shelf.zebra"), self.product]

    assert [product.id for product in session(db, Two()).products.declared()] == ["shelf.zebra", DESK]


def test_declared_and_the_workspaces_that_hold_people(db: Database) -> None:
    s = session(db, Shelf(uses_people=True))
    [declared] = s.products.declared()
    assert (declared.id, declared.plugin, declared.name, declared.uses_people) == (DESK, "shelf", "shelf.name", True)
    assert [r.id for r in declared.roles] == ["keeper", "viewer"] and declared.home == "home"
    assert s.products.workspaces(uses_people=True) == []
    made = s.products.activate(DESK, {}).workspace
    assert [w.id for w in s.products.workspaces(uses_people=True)] == [made.id]
    assert s.products.workspaces(uses_people=False) == []


def test_the_wizard_takes_its_defaults_from_the_basics(db: Database) -> None:
    def defaults(basics: Mapping[str, Any]) -> Mapping[str, Any]:
        return {"opens": "09:00"} if basics.get("country") == "DE" else {}

    s = session(db, Shelf(defaults=defaults))
    opens = {q.key: q.default for q in s.products.wizard(DESK, {"country": "DE"})}["opens"]
    assert opens == "09:00"
    assert {q.key: q.default for q in s.products.wizard(DESK, {})}["opens"] == "08:00"
    s.products.activate(DESK, {}, parameters={"country": "DE"})
    assert SETUP_CALLS[0]["opens"] == "09:00"


def test_a_product_role_is_given_only_in_its_scope(shelf: SchedulerSession) -> None:
    made = shelf.products.activate(DESK, {})
    other = shelf.workspaces.create(WorkspaceIn(name="Other")).id
    bob = Principal(kind="user", id="bob")
    keeper, everywhere = made.roles["keeper"], made.roles["keeper:organization"]
    for role, workspace in ((keeper, None), (keeper, other), (everywhere, made.workspace.id)):
        with pytest.raises(ValidationFailed) as refused:
            shelf.role_assignments.create(RoleAssignmentIn(role_id=role, principal=bob, workspace_id=workspace))
        assert [(c, p) for c, p, _ in problems(refused.value)] == [("role.scope", ("workspace_id",))]
    shelf.role_assignments.create(RoleAssignmentIn(role_id=keeper, principal=bob, workspace_id=made.workspace.id))
    shelf.role_assignments.create(RoleAssignmentIn(role_id=everywhere, principal=bob, workspace_id=None))


def test_two_activations_at_once_make_one_workspace(db: Database) -> None:
    barrier = threading.Barrier(2)
    outcomes: list[str] = []

    def activate() -> None:
        with Scheduler(db, plugins=[Shelf()], load_entry_points=False).session("acme", User(id="alice")) as s:
            barrier.wait()
            try:
                outcomes.append("made" if s.products.activate(DESK, {}).created else "found")
            except ProductActive:
                outcomes.append("refused")

    threads = [threading.Thread(target=activate) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(outcomes) == 2 and outcomes.count("made") == 1, outcomes
    assert set(outcomes) - {"made"} <= {"found", "refused"}, outcomes
    assert len(session(db).workspaces.list().items) == 1


def test_role_names_follow_a_regional_locale(db: Database) -> None:
    s = session(db, locale="de-AT")
    s.products.activate(DESK, {})
    assert set(product_roles(s)) == {"Verwalter", "Verwalter (organisationsweit)", "Betrachter"}


def test_a_long_translated_role_name_is_cut_to_fit(db: Database, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(MESSAGES, "de", {**MESSAGES["de"], "shelf.role.keeper": "V" * 190})
    s = session(db, locale="de")
    s.roles.create(RoleIn(name="V" * 190, permissions=["workspace.view"]))  # so the product's name is added too
    s.products.activate(DESK, {})
    names = [name for name in product_roles(s) if name.startswith("V")]
    assert len(names) == 2 and all(len(name) <= 200 for name in names), [len(n) for n in names]
    assert any(name.endswith("(organisationsweit)") for name in names)


def test_setup_gets_its_own_copy_of_a_default(db: Database) -> None:
    def greedy(session: SchedulerSession, workspace: WorkspaceOut, answers: Mapping[str, Any]) -> None:
        answers["rows"].append("Extra")

    session(db, Shelf(setup=greedy)).products.activate(DESK, {})
    assert session(db, tenant="globex").products.wizard(DESK)[0].default == ["North"]


def test_the_scope_is_checked_after_the_permission(db: Database) -> None:
    made = session(db).products.activate(DESK, {})
    denied = session(db, hooks=Recording(lambda check: check.action != "role.assign"))
    with pytest.raises(Forbidden):
        denied.role_assignments.create(
            RoleAssignmentIn(
                role_id=made.roles["keeper"], principal=Principal(kind="user", id="bob"), workspace_id=None
            )
        )
