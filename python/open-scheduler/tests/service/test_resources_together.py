"""`Resources.get_many` and `of_users`: many resources in one read, each as `get` gives it."""

import uuid
from decimal import Decimal
from typing import Any

import pytest

from open_scheduler.hooks import AuthCheck, User
from open_scheduler.schemas import ResourceIn, ResourceTypeIn
from open_scheduler.service import Scheduler
from open_scheduler.service import resources as module
from open_scheduler.storage import Database


class NoPrivate:
    """Everyone may do everything, except see private fields."""

    def get_current_user(self, request: Any) -> User | None:
        raise AssertionError("called without HTTP")

    def get_tenant_id(self, request: Any) -> str:
        raise AssertionError("called without HTTP")

    def authorize(self, check: AuthCheck) -> bool:
        return check.action != "resource.view_private"


def make(scheduler: Scheduler, tenant: str, count: int) -> list[uuid.UUID]:
    with scheduler.session(tenant_id=tenant, user=User(id="admin")) as s:
        defs = [{"key": "note", "label": "Note", "type": "text", "private": True}]
        kind = s.resource_types.create(
            ResourceTypeIn.model_validate({"name": "Person", "default_capacity": Decimal(1), "field_defs": defs})
        )
        return [
            s.resources.create(
                ResourceIn(resource_type_id=kind.id, name=f"{tenant} {n}", user_id=f"u{n}", fields={"note": "secret"})
            ).id
            for n in range(count)
        ]


def test_they_are_as_get_gives_them_and_only_the_tenants_own(db: Database, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(module, "_BATCH", 2)  # several batches
    ours, theirs = make(Scheduler(db), "acme", 5), make(Scheduler(db), "globex", 5)
    for hooks in (None, NoPrivate()):
        scheduler = Scheduler(db, hooks=hooks) if hooks is not None else Scheduler(db)
        with scheduler.session(tenant_id="acme", user=User(id="bob")) as s:
            one_by_one = {id: s.resources.get(id) for id in ours}
            assert s.resources.get_many([*ours, *theirs, *ours, uuid.uuid4()]) == one_by_one
            by_user = {f"u{n}": one_by_one[id] for n, id in enumerate(ours)}
            assert s.resources.of_users([*by_user, "u0", "nobody", "a\x00b"]) == by_user
            shown = {r.fields.get("note") for r in one_by_one.values()}
            assert shown == ({"secret"} if hooks is None else {None})
            assert s.resources.get_many([]) == {} == s.resources.of_users([])
