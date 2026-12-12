"""The `allowed_users` rule (M8 spec §2.5): the booking's user (whom it's for, else its creator) must be named, as a
user or through a group, in a `principals` field of each of its resources that has the field. It runs on a create and
when the resources, the type or the user change; `PrincipalDirectory.allowed_resources` answers the same check
ahead."""

from collections.abc import Generator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, Literal

import pytest

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import Forbidden, RuleRejected, ValidationFailed
from open_scheduler.hooks import AllowAll, AuthCheck, User
from open_scheduler.schemas import (
    AllowedUsersRuleIn,
    BookingPatch,
    BookingTypeOut,
    BookingTypePatch,
    ResourceOut,
    ResourcePatch,
    ResourceTypePatch,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import at, book, booking_type, place, problems, resource, resource_type, workspace

QUALIFIED = FieldDef(key="qualified", label="Qualified", type=FieldType.PRINCIPALS)
SERIAL = FieldDef(key="serial", label="Serial", type=FieldType.TEXT)
ALICE = User(id="alice")
BOB = User(id="bob", groups=("imaging",))
CAROL = User(id="carol")
DAVE = User(id="dave")


class Directory(AllowAll):
    """Bob is in `imaging` (also through `get_user`); everyone may do everything, except `denied` names who may not."""

    def __init__(self) -> None:
        self.denied: set[tuple[str, str]] = set()

    def get_user(self, tenant_id: str, user_id: str) -> User:
        return BOB if user_id == "bob" else User(id=user_id)

    def authorize(self, check: AuthCheck) -> bool:
        return (check.user.id, check.action) not in self.denied


def rule(
    field: str = "qualified",
    if_empty: Literal["anyone", "no_one"] = "anyone",
    on_violation: Literal["reject", "warn"] = "reject",
) -> AllowedUsersRuleIn:
    return AllowedUsersRuleIn(kind="allowed_users", field=field, if_empty=if_empty, on_violation=on_violation)


@dataclass
class Lab:
    scheduler: Scheduler
    hooks: Directory
    ws: WorkspaceOut
    microscope: ResourceOut
    spare: ResourceOut  # an instrument whose field is empty
    desk: ResourceOut  # of a type without the field
    use: BookingTypeOut
    plain: BookingTypeOut  # without the rule

    @contextmanager
    def as_(self, user: User) -> Generator[SchedulerSession]:
        with self.scheduler.session("acme", user) as s:
            yield s


def build(db: Database, *rules: AllowedUsersRuleIn) -> Lab:
    hooks = Directory()
    scheduler = Scheduler(db, hooks=hooks, load_entry_points=False)
    with scheduler.session("acme", ALICE) as s:
        ws = workspace(s, "Lab")
        instrument = resource_type(s, "Instrument", field_defs=[QUALIFIED, SERIAL])
        named = [{"kind": "user", "id": "alice"}, {"kind": "group", "id": "imaging"}]
        microscope = resource(s, "Microscope", type_=instrument, fields={"qualified": named})
        spare = resource(s, "Spare", type_=instrument)
        desk = resource(s, "Desk")
        for item in (microscope, spare, desk):
            place(s, ws, item)
        use = booking_type(s, ws, "Use", rules=list(rules) or [rule()])
        plain = booking_type(s, ws, "Plain")
    return Lab(scheduler, hooks, ws, microscope, spare, desk, use, plain)


def finding(position: int = 0) -> tuple[str, Any, dict[str, Any]]:
    return ("booking.not_allowed_user", ("resources", position), {"resource_id": ANY_ID, "resource_name": ANY_NAME})


class _Any:
    def __eq__(self, other: object) -> bool:
        return True


ANY_ID: Any = _Any()
ANY_NAME: Any = _Any()


def test_who_may_book_the_microscope(db: Database) -> None:
    lab = build(db)
    with lab.as_(ALICE) as s:
        book(s, lab.use, at(9), at(10), lab.microscope)
    with lab.as_(BOB) as s:  # through the group the host gives the caller
        book(s, lab.use, at(10), at(11), lab.microscope)
    with lab.as_(CAROL) as s, pytest.raises(RuleRejected) as error:
        book(s, lab.use, at(11), at(12), lab.microscope)
    assert problems(error.value) == [finding()]
    assert problems(error.value)[0][2]["resource_name"] == "Microscope"
    with lab.as_(DAVE) as s:
        book(s, lab.use, at(12), at(13), lab.microscope, booked_for="bob")  # Bob's groups through get_user
        with pytest.raises(RuleRejected):
            book(s, lab.use, at(13), at(14), lab.microscope, booked_for="carol")


def test_an_empty_field_and_a_type_without_it(db: Database) -> None:
    lab = build(db)
    with lab.as_(CAROL) as s:
        book(s, lab.use, at(9), at(10), lab.spare)  # anyone
        book(s, lab.use, at(9), at(10), lab.desk)
    lab = build(db, rule(if_empty="no_one"))
    with lab.as_(CAROL) as s:
        with pytest.raises(RuleRejected) as error:
            book(s, lab.use, at(9), at(10), lab.spare)
        assert problems(error.value) == [finding()]
        book(s, lab.use, at(9), at(10), lab.desk)  # no such field: not checked, even with no_one


def test_a_wrong_shaped_value_counts_as_empty(db: Database) -> None:
    lab = build(db, rule(if_empty="no_one"))
    with lab.as_(ALICE) as s, s._ctx.write() as raw:  # pyright: ignore[reportPrivateUsage]
        from open_scheduler.storage.models import Resource

        spare = raw.get(Resource, lab.spare.id)
        assert spare is not None
        spare.fields = {"qualified": "alice"}
    with lab.as_(ALICE) as s, pytest.raises(RuleRejected):
        book(s, lab.use, at(9), at(10), lab.spare)


def test_only_a_change_of_resources_type_or_user_rechecks(db: Database) -> None:
    lab = build(db)
    with lab.as_(ALICE) as s:
        mine = book(s, lab.use, at(9), at(10), lab.microscope)
        s.resources.update(lab.microscope.id, ResourcePatch(fields={"qualified": [{"kind": "user", "id": "bob"}]}))
        s.bookings.update(mine.id, BookingPatch(end=at(11)))  # only the times: not checked
        with pytest.raises(RuleRejected):
            s.bookings.update(mine.id, BookingPatch(booked_for="carol"))
        plain = book(s, lab.plain, at(12), at(13), lab.microscope)
        with pytest.raises(RuleRejected):
            s.bookings.update(plain.id, BookingPatch(booking_type_id=lab.use.id))
        elsewhere = book(s, lab.use, at(12), at(13), lab.desk)
        with pytest.raises(RuleRejected):
            s.bookings.update(elsewhere.id, BookingPatch(resources=[{"resource_id": lab.microscope.id}]))  # pyright: ignore[reportArgumentType]


def test_override_and_warning(db: Database) -> None:
    lab = build(db)
    with lab.as_(CAROL) as s:
        saved = book(s, lab.use, at(9), at(10), lab.microscope, override_rules=True)
        assert [(w.code, w.overridden) for w in saved.warnings] == [("booking.not_allowed_user", True)]
    lab = build(db, rule(on_violation="warn"))
    with lab.as_(CAROL) as s:
        saved = book(s, lab.use, at(9), at(10), lab.microscope)
        assert [(w.code, w.overridden) for w in saved.warnings] == [("booking.not_allowed_user", False)]


def test_the_rules_field_must_be_a_principals_field(db: Database) -> None:
    lab = build(db)
    with lab.as_(ALICE) as s:
        for field in ("serial", "nope"):
            with pytest.raises(ValidationFailed) as error:
                s.booking_types.update(lab.use.id, BookingTypePatch(rules=[rule(field)]))
            assert problems(error.value) == [
                ("value.invalid", ("rules", 0, "field"), {"reason": "not_a_principals_field"})
            ]
        # the field goes; the type's rule sent back as stored still saves, and refuses nobody
        kind = s.resource_types.get(lab.microscope.resource_type_id)
        s.resource_types.update(kind.id, ResourceTypePatch(field_defs=[SERIAL]))
        stored = s.booking_types.get(lab.use.id)
        s.booking_types.update(lab.use.id, BookingTypePatch(rules=stored.rules))
    with lab.as_(CAROL) as s:
        book(s, lab.use, at(9), at(10), lab.microscope)


def test_an_unknown_id_lets_nobody_in_and_nothing_fails(db: Database) -> None:
    lab = build(db)
    with lab.as_(ALICE) as s:
        gone = [{"kind": "user", "id": "ghost"}, {"kind": "group", "id": "nowhere"}]
        s.resources.update(lab.microscope.id, ResourcePatch(fields={"qualified": gone}))
    with lab.as_(CAROL) as s, pytest.raises(RuleRejected):
        book(s, lab.use, at(9), at(10), lab.microscope)
    with lab.as_(ALICE) as s:
        assert [r.resource_id for r in s.principal_directory.allowed_resources(lab.ws.id, lab.use.id).refused] == [
            lab.microscope.id
        ]


# --- allowed resources ahead of the booking ---------------------------------------------------------------------------


def test_allowed_resources_for_carol_alice_and_the_caller(db: Database) -> None:
    lab = build(db)
    with lab.as_(ALICE) as s:
        refused = s.principal_directory.allowed_resources(lab.ws.id, lab.use.id, "carol").refused
        assert [(r.resource_id, r.rule_index, r.reject, r.overridable) for r in refused] == [
            (lab.microscope.id, 0, True, True)
        ]
        assert s.principal_directory.allowed_resources(lab.ws.id, lab.use.id).refused == []  # the caller: Alice
        assert s.principal_directory.allowed_resources(lab.ws.id, lab.plain.id, "carol").refused == []


def test_allowed_resources_needs_view_and_book_others(db: Database) -> None:
    lab = build(db)
    lab.hooks.denied = {("carol", "workspace.book_others")}
    with lab.as_(CAROL) as s:
        s.principal_directory.allowed_resources(lab.ws.id, lab.use.id, "carol")
        with pytest.raises(Forbidden):
            s.principal_directory.allowed_resources(lab.ws.id, lab.use.id, "bob")
    lab.hooks.denied = {("carol", "workspace.view")}
    with lab.as_(CAROL) as s, pytest.raises(Forbidden):
        s.principal_directory.allowed_resources(lab.ws.id, lab.use.id)


def test_allowed_resources_with_another_workspaces_type(db: Database) -> None:
    lab = build(db)
    with lab.as_(ALICE) as s:
        theirs = booking_type(s, workspace(s, "Other"), "Theirs")
        with pytest.raises(ValidationFailed) as error:
            s.principal_directory.allowed_resources(lab.ws.id, theirs.id)
        assert problems(error.value) == [("reference.not_found", ("booking_type_id",), {"id": str(theirs.id)})]


@pytest.mark.parametrize("who", [ALICE, BOB, CAROL])
@pytest.mark.parametrize("if_empty", ["anyone", "no_one"])
def test_the_read_and_the_rule_agree(db: Database, who: User, if_empty: Literal["anyone", "no_one"]) -> None:
    lab = build(db, rule(if_empty=if_empty))
    with lab.as_(who) as s:
        refused = {r.resource_id for r in s.principal_directory.allowed_resources(lab.ws.id, lab.use.id).refused}
        for hour, item in enumerate((lab.microscope, lab.spare, lab.desk)):
            try:
                book(s, lab.use, at(hour), at(hour + 1), item)
                booked = True
            except RuleRejected:
                booked = False
            assert booked == (item.id not in refused), item.name
