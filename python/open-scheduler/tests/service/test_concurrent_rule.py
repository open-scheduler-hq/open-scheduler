"""The `concurrent` rule (M8 spec §2.4): at most `max` resources of a scope (the workspace, the resource's group in the
tree, or those sharing a field's value) busy at once with bookings of the counted types. It checks the time a change
adds, names nobody, and a rejecting one takes the workspace's lock, so two people can't both take the last slot.

`at(hour, day)` counts days from Monday, December 14, 2026."""

import time
import uuid
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Literal

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from sqlalchemy import update as sa_update

from open_scheduler.engine import Blocks, BookingSpec, OnConflict
from open_scheduler.engine.fields import FieldDef, FieldOption, FieldType
from open_scheduler.errors import Conflict, InUse, NotFound, RuleRejected, Stale, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.plugins import BookingCheck
from open_scheduler.plugins.builtin_rules import TypeRulesCheck
from open_scheduler.schemas import (
    AllocationIn,
    BookingIn,
    BookingPatch,
    BookingTypeOut,
    BookingTypePatch,
    ConcurrentRuleIn,
    FieldScope,
    NodeOut,
    NodePatch,
    ResourceOut,
    ResourceTypePatch,
    SeriesPatch,
    TemplateApplyIn,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.bookings import Bookings
from open_scheduler.service.series import Series
from open_scheduler.storage import Database
from open_scheduler.storage.models import Booking, BookingResource, BookingType, Resource, WorkspaceNode

from .build import alloc, at, book, booking_type, place, problems, resource, resource_type, workspace
from .conftest import ALICE
from .series_build import repeat
from .test_concurrency import race

OPTIONS = [FieldOption(value="eng", label="Engineering"), FieldOption(value="ops", label="Operations")]
SKILLS = [FieldOption(value="py", label="Python"), FieldOption(value="go", label="Go")]
DEPARTMENT = FieldDef(key="department", label="Department", type=FieldType.SELECT, options=OPTIONS)
SKILL = FieldDef(key="skills", label="Skills", type=FieldType.SELECT, options=SKILLS, multiple=True)
SECRET = FieldDef(key="secret", label="Secret", type=FieldType.TEXT, private=True)
PEOPLE = FieldDef(key="who", label="Who", type=FieldType.PRINCIPALS)
SEATS = FieldDef(key="seats", label="Seats", type=FieldType.NUMBER)


def limit(
    max: int = 2,
    scope: Literal["workspace", "group"] | str = "group",
    *,
    on_violation: Literal["reject", "warn"] = "reject",
    counted: list[uuid.UUID] | None = None,
) -> ConcurrentRuleIn:
    where: Any = scope if scope in ("workspace", "group") else FieldScope(field=scope)
    return ConcurrentRuleIn(
        kind="concurrent", max=max, scope=where, booking_type_ids=counted or [], on_violation=on_violation
    )


@dataclass
class Office:
    ws: WorkspaceOut
    team_a: NodeOut
    team_b: NodeOut
    ann: ResourceOut
    ben: ResourceOut
    cem: ResourceOut
    eve: ResourceOut
    dan: ResourceOut
    vacation: BookingTypeOut
    sick: BookingTypeOut


def office(s: SchedulerSession, *rules: ConcurrentRuleIn) -> Office:
    """Team A: Ann, Ben, Cem (engineering) and Eve (operations); Team B: Dan (engineering). Vacation has the rules
    (by default at most two away per team); sick leave has none."""
    ws = workspace(s, "Office")
    person = resource_type(s, "Person", field_defs=[DEPARTMENT, SKILL, SECRET, PEOPLE, SEATS])

    def person_(name: str, department: str, skills: list[str]) -> ResourceOut:
        fields = {"department": department, "skills": skills, "secret": "x"}
        return resource(s, name, type_=person, fields=fields)

    ann, ben, cem = person_("Ann", "eng", ["py"]), person_("Ben", "eng", ["go"]), person_("Cem", "eng", ["py", "go"])
    eve, dan = person_("Eve", "ops", []), person_("Dan", "eng", ["py"])
    team_a, team_b = place(s, ws, "Team A"), place(s, ws, "Team B")
    for member in (ann, ben, cem, eve):
        place(s, ws, member, parent=team_a)
    place(s, ws, dan, parent=team_b)
    sick = booking_type(s, ws, "Sick", blocks=Blocks.EVERYWHERE)
    vacation = booking_type(s, ws, "Vacation", blocks=Blocks.EVERYWHERE, rules=list(rules) or [limit()])
    return Office(ws, team_a, team_b, ann, ben, cem, eve, dan, vacation, sick)


def away(s: SchedulerSession, kind: BookingTypeOut, who: ResourceOut, day: int = 0, **kw: Any) -> Any:
    return book(s, kind, at(0, day), at(24, day), who, **kw)


def iso(moment: Any) -> str:
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def finding(o: Office, scope: str | None = "Team A", max: int = 2, day: int = 0) -> tuple[str, Any, dict[str, Any]]:
    return ("booking.concurrent_limit", ("resources", 0), {"max": max, "at": iso(at(0, day)), "scope": scope})


def test_a_warning_rule_saves_with_the_finding_and_names_nobody(s: SchedulerSession) -> None:
    o = office(s, limit(on_violation="warn"))
    away(s, o.vacation, o.ann)
    away(s, o.vacation, o.ben)
    saved = away(s, o.vacation, o.cem)
    assert [(w.code, w.params) for w in saved.warnings] == [
        ("booking.concurrent_limit", {"max": 2, "at": iso(at(0)), "scope": "Team A"})
    ]


def test_a_rejecting_rule_refuses_the_third(s: SchedulerSession) -> None:
    o = office(s)
    away(s, o.vacation, o.ann)
    away(s, o.vacation, o.ben)
    with pytest.raises(RuleRejected) as error:
        away(s, o.vacation, o.cem)
    assert problems(error.value) == [finding(o)]
    assert error.value.issues[0].overridable
    saved = away(s, o.vacation, o.cem, override_rules=True)
    assert [(w.code, w.overridden) for w in saved.warnings] == [("booking.concurrent_limit", True)]


def test_max_zero_refuses_any(s: SchedulerSession) -> None:
    o = office(s, limit(0))
    with pytest.raises(RuleRejected) as error:
        away(s, o.vacation, o.ann)
    assert problems(error.value) == [finding(o, max=0)]


def test_another_team_doesnt_count_and_the_workspace_counts_everyone(db: Database) -> None:
    with Scheduler(db, load_entry_points=False).session("acme", ALICE) as s:
        o = office(s)
        away(s, o.vacation, o.dan)
        away(s, o.vacation, o.ann)
        away(s, o.vacation, o.ben)  # Team A: two, Dan is in Team B
    with Scheduler(db, load_entry_points=False).session("other", ALICE) as s:
        o = office(s, limit(2, "workspace"))
        away(s, o.vacation, o.dan)
        away(s, o.vacation, o.ann)
        with pytest.raises(RuleRejected) as error:
            away(s, o.vacation, o.ben)
        assert problems(error.value) == [finding(o, scope=None)]


def test_a_field_scope_counts_those_sharing_the_value_and_shows_its_label(s: SchedulerSession) -> None:
    o = office(s, limit(1, "department"))
    away(s, o.vacation, o.dan)  # engineering, in Team B
    away(s, o.vacation, o.eve)  # operations
    with pytest.raises(RuleRejected) as error:
        away(s, o.vacation, o.ann)
    assert problems(error.value) == [finding(o, scope="Engineering", max=1)]


def test_a_multiple_select_scope_checks_each_shared_value(s: SchedulerSession) -> None:
    o = office(s, limit(1, "skills"))
    away(s, o.vacation, o.ben)  # go
    away(s, o.vacation, o.ann)  # py: shares nothing with Ben
    with pytest.raises(RuleRejected) as error:
        away(s, o.vacation, o.cem)  # py and go
    assert problems(error.value)[0][2]["scope"] in ("Python", "Go")
    away(s, o.vacation, o.eve)  # no skills: not checked


def test_a_private_fields_scope_has_no_name(s: SchedulerSession) -> None:
    o = office(s, limit(1, "secret"))
    away(s, o.vacation, o.ann)
    with pytest.raises(RuleRejected) as error:
        away(s, o.vacation, o.ben)
    assert problems(error.value) == [finding(o, scope=None, max=1)]


@pytest.mark.parametrize("field", ["who", "seats", "nope"])
def test_a_scope_field_must_be_a_select_or_text_field(s: SchedulerSession, field: str) -> None:
    o = office(s)
    with pytest.raises(ValidationFailed) as error:
        s.booking_types.update(o.vacation.id, BookingTypePatch(rules=[limit(1, field)]))
    assert problems(error.value) == [("value.invalid", ("rules", 0, "scope", "field"), {"reason": "scope_field_type"})]


def test_the_field_a_limit_groups_by_cant_be_removed_or_change_its_kind(s: SchedulerSession) -> None:
    """Deferred finding 294: removing it would make the rule stop limiting anything, silently. Another resource type
    with the field as a choice or text field keeps it there, so this one may drop it."""
    ws = workspace(s, "Shop")
    room = resource_type(s, "Room", field_defs=[DEPARTMENT])
    booking_type(s, ws, "Meeting", rules=[limit(1, "department")])
    for kept in ([], [SEATS.model_copy(update={"key": "department"})]):
        with pytest.raises(InUse) as error:
            s.resource_types.update(room.id, ResourceTypePatch(field_defs=kept))
        assert (error.value.code, error.value.params) == ("field.in_use", {"key": "department"})
    s.resource_types.update(room.id, ResourceTypePatch(field_defs=[DEPARTMENT, SEATS]))  # kept: fine
    desk = resource_type(s, "Desk", field_defs=[DEPARTMENT])
    assert s.resource_types.update(room.id, ResourceTypePatch(field_defs=[])).field_defs == []
    with pytest.raises(InUse):
        s.resource_types.update(desk.id, ResourceTypePatch(field_defs=[]))


def test_a_limit_whose_field_is_gone_may_be_sent_back_as_stored(s: SchedulerSession) -> None:
    """The field went with the only resource type that had it (deleted without resources): the rules come back as they
    are stored, so the booking type can still be edited; a new rule on the field is still refused."""
    ws = workspace(s, "Shop")
    room = resource_type(s, "Room", field_defs=[DEPARTMENT])
    meeting = booking_type(s, ws, "Meeting", rules=[limit(1, "department")])
    s.resource_types.delete(room.id)
    sent = BookingTypePatch(name="Talk", rules=meeting.rules)  # pyright: ignore[reportArgumentType]
    assert s.booking_types.update(meeting.id, sent).name == "Talk"
    with pytest.raises(ValidationFailed):
        s.booking_types.update(meeting.id, BookingTypePatch(rules=[limit(2, "department")]))


def test_deleting_a_workspace_takes_its_lock_first(s: SchedulerSession, monkeypatch: pytest.MonkeyPatch) -> None:
    """Deferred finding 295: a ruled booking write locks the workspace before its rows; a delete that didn't could
    deadlock with it on PostgreSQL. Taking the lock first, it waits for the booking, or the booking for it."""
    o = office(s)
    locked: list[list[uuid.UUID]] = []
    real = Database.lock_workspaces

    def spy(self: Database, session: Any, ids: Any) -> set[uuid.UUID]:
        locked.append(list(ids))
        return real(self, session, ids)

    monkeypatch.setattr(Database, "lock_workspaces", spy)
    s.workspaces.delete(o.ws.id)
    assert locked == [[o.ws.id]]


def test_a_ruled_booking_in_a_workspace_deleted_meanwhile_is_not_found(
    s: SchedulerSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The booking that waited for the delete's lock finds the workspace gone: 404, not a foreign key's error."""
    o = office(s)
    monkeypatch.setattr(Database, "lock_workspaces", lambda self, session, ids: set())  # pyright: ignore[reportUnknownLambdaType]
    with pytest.raises(NotFound):
        away(s, o.vacation, o.ann)


def test_top_level_resources_are_one_group(s: SchedulerSession) -> None:
    ws = workspace(s, "Flat")
    rooms = [resource(s, name) for name in ("R1", "R2", "R3")]
    for room in rooms:
        place(s, ws, room)
    kind = booking_type(s, ws, "Use", rules=[limit(2)])
    book(s, kind, at(9), at(10), rooms[0])
    book(s, kind, at(9), at(10), rooms[1])
    with pytest.raises(RuleRejected) as error:
        book(s, kind, at(9), at(10), rooms[2])
    assert problems(error.value)[0][2]["scope"] is None


def test_a_group_under_a_resource_is_named_after_that_resource(s: SchedulerSession) -> None:
    """A resource node can hold others (a lab with its instruments): their group is named by the lab's name."""
    ws = workspace(s, "Labs")
    lab = resource(s, "Wet lab")
    parent = place(s, ws, lab)
    tools = [resource(s, name) for name in ("Pipette", "Scale")]
    for tool in tools:
        place(s, ws, tool, parent=parent)
    kind = booking_type(s, ws, "Use", rules=[limit(1)])
    book(s, kind, at(9), at(10), tools[0])
    with pytest.raises(RuleRejected) as error:
        book(s, kind, at(9), at(10), tools[1])
    assert problems(error.value)[0][2]["scope"] == "Wet lab"


def test_requested_counts_declined_and_cancelled_dont(s: SchedulerSession) -> None:
    o = office(s)
    away(s, o.vacation, o.ann, status="requested")
    cancelled = away(s, o.vacation, o.ben)
    s.bookings.cancel(cancelled.id)
    away(s, o.vacation, o.eve)
    with pytest.raises(RuleRejected):
        away(s, o.vacation, o.cem)


def test_one_booking_for_three_people_counts_three(s: SchedulerSession) -> None:
    o = office(s)
    with pytest.raises(RuleRejected):
        book(s, o.vacation, at(0), at(24), o.ann, o.ben, o.cem)


def test_only_added_time_is_checked(s: SchedulerSession) -> None:
    o = office(s)
    away(s, o.vacation, o.ann)
    away(s, o.vacation, o.ben, override_rules=False)
    cems = away(s, o.vacation, o.cem, day=1)
    away(s, o.vacation, o.ann, day=2)
    away(s, o.vacation, o.ben, day=2)
    # Cem's Tuesday grows into Wednesday, where two are away: refused for Wednesday only
    with pytest.raises(RuleRejected) as error:
        s.bookings.update(cems.id, BookingPatch(end=at(24, 2)))
    assert problems(error.value)[0][2]["at"] == iso(at(0, 2))
    # an over-limit booking moved to a free day passes
    over = away(s, o.vacation, o.cem, override_rules=True)
    s.bookings.update(over.id, BookingPatch(start=at(0, 3), end=at(24, 3)))


def test_changing_resources_or_type_rechecks_all_of_it(s: SchedulerSession) -> None:
    o = office(s)
    away(s, o.vacation, o.ann)
    away(s, o.vacation, o.ben)
    eves = away(s, o.sick, o.eve)
    with pytest.raises(RuleRejected):
        s.bookings.update(eves.id, BookingPatch(booking_type_id=o.vacation.id))
    cems = away(s, o.vacation, o.cem, day=1)
    with pytest.raises(RuleRejected):
        s.bookings.update(cems.id, BookingPatch(start=at(0), end=at(24, 1)))


def test_counted_types_without_the_rule_are_counted_not_checked(db: Database, monkeypatch: pytest.MonkeyPatch) -> None:
    locks: list[object] = []
    with Scheduler(db, load_entry_points=False).session("acme", ALICE) as s:
        o = office(s)
        s.booking_types.update(o.vacation.id, BookingTypePatch(rules=[limit(counted=[o.vacation.id, o.sick.id])]))
        original = db.lock_workspaces

        def spy(session: Any, ids: Any) -> Any:
            locks.append(list(ids))
            return original(session, ids)

        monkeypatch.setattr(db, "lock_workspaces", spy)
        away(s, o.sick, o.ann)
        away(s, o.sick, o.ben)
        away(s, o.sick, o.cem)  # sick leave has no rule: never refused, never locks
        assert locks == []
        with pytest.raises(RuleRejected):
            away(s, o.vacation, o.eve)  # but it counts for vacation
        assert locks == [[o.ws.id]]


def test_group_scope_follows_the_tree_now(s: SchedulerSession) -> None:
    o = office(s)
    away(s, o.vacation, o.ann)
    away(s, o.vacation, o.ben)
    eve = next(n for n in s.nodes.list(o.ws.id) if n.resource_id == o.eve.id)
    s.nodes.update(eve.id, NodePatch(parent_id=o.team_b.id))
    away(s, o.vacation, o.eve)  # in Team B now, with Dan home
    cem = next(n for n in s.nodes.list(o.ws.id) if n.resource_id == o.cem.id)
    s.nodes.update(cem.id, NodePatch(parent_id=o.team_b.id))
    away(s, o.vacation, o.cem)  # Team B: Eve and Cem, two


def test_series_occurrences_checked_and_locked_once(db: Database, monkeypatch: pytest.MonkeyPatch) -> None:
    order: list[str] = []
    with Scheduler(db, load_entry_points=False).session("acme", ALICE) as s:
        o = office(s)
        away(s, o.vacation, o.ann, day=7)
        away(s, o.vacation, o.ben, day=7)
        workspaces, series = db.lock_workspaces, db.lock_series

        def spy_workspaces(session: Any, ids: Any) -> Any:
            order.append("workspaces")
            return workspaces(session, ids)

        def spy_series(session: Any, id: Any) -> Any:
            order.append("series")
            return series(session, id)

        monkeypatch.setattr(db, "lock_workspaces", spy_workspaces)
        monkeypatch.setattr(db, "lock_series", spy_series)
        made = repeat(s, o.vacation, at(0), at(24), o.cem, rule="FREQ=WEEKLY;COUNT=3", on_conflict="skip")
        assert [b.start for b in made.bookings] == [at(0), at(0, 14)]
        assert [r.start for r in made.skipped] == [at(0, 7)]
        assert order == ["workspaces"]
        order.clear()
        s.series.update(made.id, SeriesPatch(resources=[alloc(o.cem), alloc(o.eve)], on_conflict="skip"))
        assert order[:2] == ["workspaces", "series"]


def test_retype_during_update_is_stale(db: Database, monkeypatch: pytest.MonkeyPatch) -> None:
    """The type is read without a rule; before the booking's locks, another write gives it a rejecting one (here,
    in the same transaction, just before the re-read): the update didn't take the workspace's lock, so it's `Stale`
    and the client tries again. Likewise for a series."""
    scheduler = Scheduler(db, load_entry_points=False)
    with scheduler.session("acme", ALICE) as s:
        o = office(s)
        free = booking_type(s, o.ws, "Free")
        eves = away(s, free, o.eve)
        made = repeat(s, free, at(0, 1), at(24, 1), o.ann, rule="FREQ=WEEKLY;COUNT=2")
    rule = limit().model_dump(mode="json")

    def retype(session: Any) -> None:
        session.execute(sa_update(BookingType).where(BookingType.id == free.id).values(rules=[rule]))

    reread, lock = Bookings.lock_and_reread, Series._lock  # pyright: ignore[reportPrivateUsage]

    def retyped_meanwhile(self: Any, session: Any, *args: Any, **kw: Any) -> Any:
        retype(session)
        return reread(self, session, *args, **kw)

    def retyped_before_the_series_lock(self: Any, session: Any, *args: Any, **kw: Any) -> Any:
        retype(session)
        return lock(self, session, *args, **kw)

    monkeypatch.setattr(Bookings, "lock_and_reread", retyped_meanwhile)
    with scheduler.session("acme", ALICE) as s, pytest.raises(Stale):
        s.bookings.update(eves.id, BookingPatch(end=at(24, 2)))
    monkeypatch.setattr(Bookings, "lock_and_reread", reread)
    monkeypatch.setattr(Series, "_lock", retyped_before_the_series_lock)
    with scheduler.session("acme", ALICE) as s, pytest.raises(Stale):
        s.series.update(made.id, SeriesPatch(description="moved"))


def test_a_rule_naming_another_workspaces_type_is_refused(s: SchedulerSession) -> None:
    o = office(s)
    theirs = booking_type(s, workspace(s, "Other"), "Theirs")
    with pytest.raises(ValidationFailed) as error:
        s.booking_types.update(o.vacation.id, BookingTypePatch(rules=[limit(counted=[theirs.id])]))
    assert problems(error.value) == [
        ("reference.not_found", ("rules", 0, "booking_type_ids", 0), {"id": str(theirs.id)})
    ]


def test_a_template_keeps_the_rule_and_its_counted_types(s: SchedulerSession) -> None:
    """M4's round trip: the export names the counted types by ref, and applying it counts the new workspace's."""
    o = office(s)
    s.booking_types.update(
        o.vacation.id, BookingTypePatch(rules=[limit(2, "department", counted=[o.vacation.id, o.sick.id])])
    )
    document = s.templates.export(o.ws.id)
    vacation = next(t for t in document["booking_types"] if t["name"] == "Vacation")
    [rule] = vacation["rules"]
    assert rule["kind"] == "concurrent" and rule["scope"] == {"field": "department"} and len(rule["booking_types"]) == 2
    document["workspace"]["name"] = "Copy"
    applied = s.templates.apply(TemplateApplyIn(template=document, samples=False))
    types = {t.name: t for t in s.booking_types.list(applied.workspace.id).items}
    [copied] = types["Vacation"].rules
    assert isinstance(copied, ConcurrentRuleIn)
    assert set(copied.booking_type_ids) == {types["Vacation"].id, types["Sick"].id}


def test_without_a_read_view_the_rule_is_unavailable(s: SchedulerSession) -> None:
    o = office(s)
    stored = s.booking_types.get(o.vacation.id)
    from open_scheduler.service.booking_types import type_rules
    from open_scheduler.storage.models import BookingType

    with s._ctx.read() as raw:  # pyright: ignore[reportPrivateUsage]
        row = raw.get(BookingType, stored.id)
        assert row is not None
        rules = type_rules(row)
    spec = BookingSpec("b", str(o.ws.id), Blocks.EVERYWHERE, OnConflict.REJECT, at(0), at(24), ())
    check = BookingCheck(candidate=spec, stored=None, existing=(), capacities={}, now=at(0), booking_type=rules)
    found = TypeRulesCheck().validate_booking(check)
    assert [(f.code, f.overridable) for f in found] == [("rule.unavailable", True)]


def test_reading_past_the_cap_is_rule_read_limit(db: Database) -> None:
    scheduler = Scheduler(db, load_entry_points=False)
    with scheduler.session("acme", ALICE) as s:
        o = office(s)
        away(s, o.vacation, o.ann)
        away(s, o.sick, o.ben)
    scheduler.rule_read_limit = 0
    with scheduler.session("acme", ALICE) as s, pytest.raises(RuleRejected) as error:
        away(s, o.vacation, o.cem)
    assert [i.code for i in error.value.issues] == ["rule.read_limit"]


def test_a_check_in_a_big_workspace_is_quick(s: SchedulerSession) -> None:
    """2,000 people in 20 teams, 4,000 bookings of a counted type (spec §13 row 1): a check under the rule takes
    under a second. The world is stored directly: through the service it takes minutes."""
    ws = workspace(s, "Big")
    kind_of = resource_type(s, "Person")
    busy = booking_type(s, ws, "Busy", blocks=Blocks.EVERYWHERE)
    kind = booking_type(s, ws, "Leave", blocks=Blocks.EVERYWHERE, rules=[limit(5, counted=[busy.id])])
    people: list[uuid.UUID] = []
    with s._ctx.write() as raw:  # pyright: ignore[reportPrivateUsage]
        for team in range(20):
            group = WorkspaceNode(id=uuid.uuid4(), workspace_id=ws.id, label=f"Team {team}", position=team)
            raw.add(group)
            for member in range(100):
                person = Resource(
                    id=uuid.uuid4(), resource_type_id=kind_of.id, name=f"P{team}-{member}", capacity=Decimal(1)
                )
                raw.add(person)
                node = WorkspaceNode(workspace_id=ws.id, parent_id=group.id, resource_id=person.id, position=member)
                raw.add(node)
                people.append(person.id)
        raw.flush()
        for index, person_id in enumerate(people):
            for day in (index % 5, 7 + index % 5):  # each day 20 of a team
                allocation = BookingResource(resource_id=person_id, amount=None)
                raw.add(
                    Booking(
                        workspace_id=ws.id,
                        booking_type_id=busy.id,
                        start_at=at(0, day),
                        end_at=at(24, day),
                        status="confirmed",
                        allocations=[allocation],
                    )
                )
    started = time.perf_counter()
    with pytest.raises(RuleRejected):
        s.bookings.create(
            BookingIn(
                booking_type_id=kind.id, start=at(0, 3), end=at(24, 3), resources=[AllocationIn(resource_id=people[7])]
            )
        )
    assert time.perf_counter() - started < 1.0


# --- simultaneous requests (PostgreSQL is where the lock is tested; SQLite passes by construction) -------------------


def test_two_people_race_for_the_last_slot(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        o = office(s)
    for round_ in range(5):
        day = round_ + 1
        with scheduler.session("acme", ALICE) as s:
            away(s, o.vacation, o.ann, day=day)
        results = race(
            scheduler,
            [lambda s, d=day: away(s, o.vacation, o.cem, day=d), lambda s, d=day: away(s, o.vacation, o.eve, day=d)],
        )
        assert results == sorted(["ok", RuleRejected.__name__]), results


def test_tree_and_resource_writes_during_bookings_dont_deadlock(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        o = office(s, limit(10))
        spares = [resource(s, f"Spare {i}") for i in range(5)]
        for spare in spares:
            place(s, o.ws, spare, parent=o.team_b)
    for round_ in range(5):
        eve = next(n for n in _nodes(scheduler, o.ws.id) if n.resource_id == o.eve.id)
        parent = o.team_b.id if round_ % 2 == 0 else o.team_a.id
        results = race(
            scheduler,
            [
                lambda s, e=eve, p=parent: s.nodes.update(e.id, NodePatch(parent_id=p)),
                lambda s, r=spares[round_]: s.resources.delete(r.id),
                lambda s, d=round_: away(s, o.vacation, o.cem, day=d + 1),
            ],
        )
        assert results == ["ok", "ok", "ok"], results


def _nodes(scheduler: Scheduler, workspace_id: uuid.UUID) -> list[NodeOut]:
    with scheduler.session("acme", ALICE) as s:
        return s.nodes.list(workspace_id)


@settings(max_examples=25, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(st.lists(st.tuples(st.integers(0, 3), st.integers(0, 4), st.integers(1, 3)), min_size=1, max_size=12))
def test_rejecting_rule_never_exceeded(scheduler: Scheduler, steps: list[tuple[int, int, int]]) -> None:
    """Random creates and updates under `max: 2` per team never leave more than two of a team away at once."""
    tenant = f"t{uuid.uuid4().hex[:12]}"
    with scheduler.session(tenant, User(id="alice")) as s:
        o = office(s)
        team = [o.ann, o.ben, o.cem, o.eve]
        made: list[Any] = []
        for who, day, length in steps:
            try:
                if made and who == 3 and day % 2:
                    target = made[day % len(made)]
                    s.bookings.update(target.id, BookingPatch(end=at(24, day + length)))
                else:
                    made.append(book(s, o.vacation, at(0, day), at(24, day + length - 1), team[who]))
            except (RuleRejected, ValidationFailed, Conflict):
                pass
        listed = s.bookings.list(o.ws.id, start=at(0), end=at(24, 20)).items
    for hour in range(0, 24 * 20, 6):
        t = at(hour)
        busy = {b.resources[0].resource_id for b in listed if b.start <= t < b.end and b.status == "confirmed"}
        assert len(busy & {p.id for p in [o.ann, o.ben, o.cem, o.eve]}) <= 2
