"""Workspace writes ask targeted actions (M10 spec §3.1)."""

from collections.abc import Callable
from contextlib import suppress
from datetime import date
from decimal import Decimal

import pytest

from open_scheduler.errors import Forbidden, InvalidState
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    BookingTypePatch,
    CarryOverRunIn,
    NodeIn,
    NodePatch,
    Principal,
    QuotaAllowanceIn,
    QuotaAllowancePatch,
    QuotaGrantIn,
    QuotaGrantPatch,
    QuotaIn,
    QuotaOut,
    QuotaPatch,
    QuotaRecomputeIn,
    RoleAssignmentIn,
)
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from .build import booking_type, resource, workspace
from .targeted import Recording, old_actions, targeted

OWNER = User(id="owner")


def test_nodes_and_booking_types_ask_their_action_once_with_its_target(db: Database) -> None:
    host = Recording(lambda check: True)
    with Scheduler(db, host, load_entry_points=False).session("acme", OWNER) as s:
        ws = workspace(s)
        res = resource(s, "R")
        host.checks.clear()
        node = s.nodes.create(ws.id, NodeIn(resource_id=res.id))
        s.nodes.update(node.id, NodePatch(position=0))
        s.nodes.delete(node.id)
        type_ = booking_type(s, ws, "Meeting")
        s.booking_types.update(type_.id, BookingTypePatch(blocks=type_.blocks))
        s.booking_types.update(type_.id, BookingTypePatch(name="Talk"))
        s.booking_types.delete(type_.id)
        got = [(a, t.op, t.changes, t.workspace_id) for a, t in targeted(host)]
    assert got == [
        ("node.write", "create", frozenset({"resource_id"}), ws.id),
        ("node.write", "update", frozenset(), ws.id),  # it is already first
        ("node.write", "delete", frozenset(), ws.id),
        ("booking_type.write", "create", got[3][2], ws.id),
        ("booking_type.write", "update", frozenset(), ws.id),
        ("booking_type.write", "update", frozenset({"name"}), ws.id),
        ("booking_type.write", "delete", frozenset(), ws.id),
    ]
    assert {"workspace_id", "name", "blocks"} <= got[3][2]
    assert old_actions(host) == []  # none of these writes asks `workspace.admin` any more


def test_quota_writes_ask_their_action_once_with_its_target(db: Database) -> None:
    host = Recording(lambda check: True)
    with Scheduler(db, host, load_entry_points=False).session("acme", OWNER) as s:
        ws = workspace(s)
        type_ = booking_type(s, ws, "Meeting")
        body = QuotaIn(
            workspace_id=ws.id,
            name="Q",
            booking_type_ids=[type_.id],
            unit="bookings",
            per="workspace",
            period="none",
            allowance=Decimal(5),
        )
        host.checks.clear()
        quota = s.quotas.create(body)
        s.quotas.update(quota.id, QuotaPatch(allowance=Decimal(6)))
        s.quotas.recompute(quota.id, QuotaRecomputeIn())
        with suppress(InvalidState):  # it doesn't carry over: refused after the check
            s.quotas.carry_over(quota.id, CarryOverRunIn())
        grant = s.quota_grants.create(quota.id, QuotaGrantIn(amount=Decimal(1), valid_from=date(2027, 1, 1)))
        s.quota_grants.update(grant.id, QuotaGrantPatch(note="x"))
        s.quota_grants.delete(grant.id)
        own = s.quota_allowances.create(quota.id, QuotaAllowanceIn(amount=Decimal(1), valid_from=date(2027, 1, 1)))
        s.quota_allowances.update(own.id, QuotaAllowancePatch.model_validate({"amount": 2}))
        s.quota_allowances.delete(own.id)
        s.quotas.delete(quota.id)
        got = [
            (a, t.op, t.record is None, isinstance(t.quota, QuotaOut), [c.id for c in t.counted])
            for a, t in targeted(host)
        ]
    one = [type_.id]
    assert got == [
        ("quota.write", "create", True, False, one),
        *[("quota.write", "update", False, False, one)] * 2,  # asked again once locked
        *[("quota.write", "run", False, False, one)] * 2,  # recompute
        ("quota.write", "run", False, False, one),  # carry-over asks once: no lock before its 409
        *[("quota.write", "create", True, True, one)] * 2,
        *[("quota.write", "update", False, True, one)] * 2,
        *[("quota.write", "delete", False, True, one)] * 2,
        *[("quota.write", "create", True, True, one)] * 2,
        *[("quota.write", "update", False, True, one)] * 2,
        *[("quota.write", "delete", False, True, one)] * 2,
        *[("quota.write", "delete", False, False, one)] * 2,
    ]
    assert "workspace.admin" not in old_actions(host)


@pytest.mark.parametrize(
    ("preset", "scope", "allowed"),
    [
        ("admin", "workspace", True),
        ("owner", "tenant", True),
        ("planner", "workspace", False),
        ("member", "workspace", False),
    ],
)
def test_workspace_writes_allow_whom_they_allowed(db: Database, preset: str, scope: str, allowed: bool) -> None:
    """With `decide()`: `workspace.admin` in the workspace, as before."""
    with Scheduler(db, load_entry_points=False).session("acme", User(id="setup")) as setup:
        presets = {str(r.preset): r for r in setup.roles.presets()}
        ws = workspace(setup)
        setup.role_assignments.create(
            RoleAssignmentIn(
                role_id=presets[preset].id,
                principal=Principal(kind="user", id="mia"),
                workspace_id=None if scope == "tenant" else ws.id,
            )
        )
        res = resource(setup, "R")
        type_ = booking_type(setup, ws, "Meeting")
        quota = setup.quotas.create(
            QuotaIn(
                workspace_id=ws.id,
                name="Q",
                booking_type_ids=[type_.id],
                unit="bookings",
                per="workspace",
                period="none",
                allowance=Decimal(5),
            )
        )
    with Scheduler(db, Recording(), load_entry_points=False).session("acme", User(id="mia")) as mia:
        attempts: list[Callable[[], object]] = [
            lambda: mia.nodes.create(ws.id, NodeIn(resource_id=res.id)),
            lambda: mia.booking_types.update(type_.id, BookingTypePatch(name="Talk")),
            lambda: mia.quotas.update(quota.id, QuotaPatch(allowance=Decimal(6))),
        ]
        for attempt in attempts:
            if allowed:
                attempt()
            else:
                with pytest.raises(Forbidden):
                    attempt()
