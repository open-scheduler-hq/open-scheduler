"""Rules limited to resources through the services (M10 spec §3.7): a rule with `resource_ids` replaces the type's rule
of its kind for those resources; two limited rules of a kind may not share a resource; ids are checked when they're
new, and a type without limits stores its rules as before."""

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import (
    AllowedUsersRuleIn,
    BookingTypeOut,
    BookingTypePatch,
    DurationRuleIn,
    NoticeRuleIn,
    PluginRuleIn,
    ResourceOut,
    WorkspaceOut,
)
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import BookingType

from ..plugins.kinds import KINDS
from .build import book, booking_type, place, problems, resource, resource_type, workspace
from .test_plugin_field_types import session

NOW = datetime(2026, 12, 1, 12, tzinfo=UTC)  # the tests' clock
QUALIFIED = FieldDef(key="qualified", label="Qualified", type=FieldType.PRINCIPALS)


@pytest.fixture
def two(s: SchedulerSession) -> Iterator[tuple[WorkspaceOut, ResourceOut, ResourceOut]]:
    ws = workspace(s)
    quick, slow = resource(s, "Quick"), resource(s, "Slow")
    place(s, ws, quick)
    place(s, ws, slow)
    yield ws, quick, slow


def notice(min: str, *only: ResourceOut) -> NoticeRuleIn:
    return NoticeRuleIn(kind="notice", min=min, resource_ids=[r.id for r in only])


def stored_rules(db: Database, kind: BookingTypeOut) -> list[dict[str, object]]:
    with db.session("acme") as raw:
        row = raw.scalars(select(BookingType).where(BookingType.id == kind.id)).one()
        return list(row.rules)


def test_a_limited_rule_replaces_the_type_rule_for_its_resource(
    s: SchedulerSession, two: tuple[WorkspaceOut, ResourceOut, ResourceOut]
) -> None:
    ws, quick, slow = two
    kind = booking_type(s, ws, "Use", rules=[notice("P1D"), notice("PT1H", quick)])
    assert [r.resource_ids for r in kind.rules] == [[], [quick.id]]
    book(s, kind, NOW + timedelta(hours=2), NOW + timedelta(hours=3), quick)  # the clock runs on from NOW
    with pytest.raises(ValidationFailed) as error:
        book(s, kind, NOW + timedelta(hours=3), NOW + timedelta(hours=4), slow)
    assert [code for code, _, _ in problems(error.value)] == ["booking.too_soon"]


def test_two_limited_rules_of_a_kind_may_not_share_a_resource(
    s: SchedulerSession, two: tuple[WorkspaceOut, ResourceOut, ResourceOut]
) -> None:
    ws, quick, slow = two
    duration = DurationRuleIn(kind="duration", max="PT2H", resource_ids=[quick.id])
    booking_type(s, ws, "Fine", rules=[notice("PT1H", quick), duration, notice("PT2H", slow)])
    with pytest.raises(ValidationFailed) as error:
        booking_type(s, ws, "Use", rules=[notice("PT1H", quick, slow), notice("PT2H", quick)])
    reason = {"reason": "overlapping_resources", "rule": 0}
    assert problems(error.value) == [("value.invalid", ("rules", 1, "resource_ids"), reason)]


def test_a_limited_rule_names_resources_of_the_tenant(
    s: SchedulerSession, two: tuple[WorkspaceOut, ResourceOut, ResourceOut]
) -> None:
    ws, _, _ = two
    unknown = uuid.uuid4()
    with pytest.raises(ValidationFailed) as error:
        booking_type(s, ws, "Use", rules=[NoticeRuleIn(kind="notice", min="PT1H", resource_ids=[unknown])])
    assert problems(error.value) == [("reference.not_found", ("rules", 0, "resource_ids", 0), {"id": str(unknown)})]


def test_rules_without_limits_are_stored_as_before_and_read_back_unchanged(
    s: SchedulerSession, db: Database, two: tuple[WorkspaceOut, ResourceOut, ResourceOut]
) -> None:
    ws, quick, _ = two
    kind = booking_type(s, ws, "Use", rules=[notice("P1D"), notice("PT1H", quick)])
    before = stored_rules(db, kind)
    assert "resource_ids" not in before[0] and before[1]["resource_ids"] == [str(quick.id)]
    s.booking_types.update(kind.id, BookingTypePatch(rules=list(kind.rules)))
    assert stored_rules(db, kind) == before


def test_a_rule_naming_a_deleted_resource_still_saves_as_read(
    s: SchedulerSession, two: tuple[WorkspaceOut, ResourceOut, ResourceOut]
) -> None:
    ws, quick, _ = two
    kind = booking_type(s, ws, "Use", rules=[notice("PT1H", quick)])
    s.resources.delete(quick.id)
    renamed = s.booking_types.update(kind.id, BookingTypePatch(name="Renamed", rules=list(kind.rules)))
    assert renamed.name == "Renamed" and renamed.rules == kind.rules


def test_allowed_resources_honours_a_limited_rule(s: SchedulerSession) -> None:
    ws = workspace(s)
    instrument = resource_type(s, "Instrument", field_defs=[QUALIFIED])
    bobs_only = {"qualified": [{"kind": "user", "id": "bob"}]}
    quick = resource(s, "Quick", type_=instrument, fields=bobs_only)
    slow = resource(s, "Slow", type_=instrument, fields=bobs_only)
    place(s, ws, quick)
    place(s, ws, slow)
    rule = AllowedUsersRuleIn(kind="allowed_users", field="qualified", resource_ids=[quick.id])
    kind = booking_type(s, ws, "Use", rules=[rule])
    refused = s.principal_directory.allowed_resources(ws.id, kind.id).refused
    assert [r.resource_id for r in refused] == [quick.id]


def test_a_plugin_rule_limited_to_one_resource_is_checked_only_for_it(db: Database) -> None:
    with session(db, KINDS) as s:
        ws = workspace(s)
        pager, phone = resource(s, "Pager"), resource(s, "Phone")
        place(s, ws, pager)
        place(s, ws, phone)
        weekends = PluginRuleIn(
            kind="plugin", name="kinds.weekdays", params={"days": ["sat", "sun"]}, resource_ids=[pager.id]
        )
        kind = booking_type(s, ws, "On call", rules=[weekends])
        tuesday = datetime(2026, 12, 15, 9, tzinfo=UTC)
        book(s, kind, tuesday, tuesday + timedelta(hours=8), phone)
        with pytest.raises(ValidationFailed) as error:
            book(s, kind, tuesday, tuesday + timedelta(hours=8), pager)
        assert [code for code, _, _ in problems(error.value)] == ["kinds.weekdays.outside"]
