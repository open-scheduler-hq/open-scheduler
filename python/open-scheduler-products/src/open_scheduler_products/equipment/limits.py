"""A category's and an item's own booking rules (M10 spec §6.2, §3.7): the notice and length rules of the category's
booking type. The category's of a kind is the first rule of that kind without `resource_ids` that rejects; an item's
are rules limited to it, which items with the same bounds share. Every other rule of the booking type is kept as it is
stored."""

import logging
import uuid
from collections.abc import Callable, Sequence
from typing import Any, Final, Literal

from pydantic import BaseModel, ConfigDict, field_validator, model_validator
from pydantic_core import PydanticCustomError
from sqlalchemy import select

from open_scheduler.engine.durations import not_longer, parse_duration
from open_scheduler.errors import SchedulerError
from open_scheduler.schemas import BookingTypeOut, BookingTypePatch, IsoDuration
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import Resource

from ..models import EquipmentCategoryRow
from .categories import category_row, item_of
from .presets import QUALIFIED

__all__ = ["Bounds", "RuleInAdvanced", "RulesFull", "RulesIn", "prune_item", "put_category_rules", "put_item_rules"]

log = logging.getLogger(__name__)

KINDS: Final = ("notice", "duration")
MAX_RULES: Final = 20  # the library's, per booking type
MAX_LIMITED: Final = 100  # the library's, resources per rule

Kind = Literal["notice", "duration"]
Rule = dict[str, Any]

ZERO: Final = parse_duration("PT0S")


class RulesFull(SchedulerError):
    """The booking type holds the library's most rules already."""

    status = 409
    default_code = "products.rules_full"


class RuleInAdvanced(SchedulerError):
    """The item has a warning rule of the kind, set in Advanced: the library takes one limited rule of a kind each."""

    status = 409
    default_code = "products.rule_in_advanced"


class Bounds(BaseModel):
    """At least `min` and at most `max` (at least one of them; a `max` of zero is 422 `value.invalid`, `zero`), ISO
    8601 durations: for `notice`, how long ahead of its start a booking is made; for `duration`, how long it lasts."""

    model_config = ConfigDict(extra="forbid")

    min: IsoDuration | None = None
    max: IsoDuration | None = None

    @field_validator("max")
    @classmethod
    def _not_zero(cls, value: str | None) -> str | None:
        """A max of zero lets nothing be booked; a min of zero is no limit, which is allowed."""
        if value is not None and not_longer(parse_duration(value), ZERO):
            raise PydanticCustomError("value.invalid", "max is zero", {"reason": "zero"})
        return value

    @model_validator(mode="after")
    def _either_and_in_order(self) -> "Bounds":
        if self.min is None and self.max is None:
            raise PydanticCustomError("value.invalid", "min or max is needed", {"reason": "min_or_max_required"})
        if (
            self.min is not None
            and self.max is not None
            and not not_longer(parse_duration(self.min), parse_duration(self.max))
        ):
            raise PydanticCustomError("value.invalid", "max is shorter than min", {"reason": "shorter_than_min"})
        return self


class RulesIn(BaseModel):
    """The notice and length rules; null: none of that kind."""

    model_config = ConfigDict(extra="forbid")

    notice: Bounds | None
    duration: Bounds | None


def _wanted(body: RulesIn) -> dict[Kind, Bounds | None]:
    return {"notice": body.notice, "duration": body.duration}


def _rule(kind: Kind, bounds: Bounds, resource_ids: Sequence[str] = ()) -> Rule:
    return {"kind": kind, "min": bounds.min, "max": bounds.max, "resource_ids": list(resource_ids)}


def _ours(rule: Rule) -> bool:
    return rule["kind"] in KINDS


def _limited(rule: Rule) -> bool:
    return bool(rule.get("resource_ids"))


def _rejects(rule: Rule) -> bool:
    return rule.get("on_violation", "reject") == "reject"


def _same(rule: Rule, kind: Kind, bounds: Bounds) -> bool:
    return (
        rule["kind"] == kind
        and rule.get("min") == bounds.min
        and rule.get("max") == bounds.max
        and rule.get("on_violation", "reject") == "reject"
    )


def _stored(session: SchedulerSession, booking_type_id: uuid.UUID) -> list[Rule]:
    return [r.model_dump(mode="json") for r in session.booking_types.get(booking_type_id).rules]


def _save(
    session: SchedulerSession, booking_type_id: uuid.UUID, before: list[Rule], rules: list[Rule]
) -> BookingTypeOut:
    if rules == before:
        return session.booking_types.get(booking_type_id)
    if len(rules) > MAX_RULES:
        raise RulesFull("the booking type holds the most rules it can", params={"max": MAX_RULES})
    return session.booking_types.update(booking_type_id, BookingTypePatch.model_validate({"rules": rules}))


def put_category_rules(session: SchedulerSession, resource_type_id: uuid.UUID, body: RulesIn) -> BookingTypeOut:
    """Replace the category's own notice and length rules, in the write that is running, as the caller: of each kind,
    the first that is limited to no resource and rejects, where it was, or a new one last; every other rule of the
    booking type as it is (a warning, or a second rule of a kind, that Advanced set); the qualification check back if
    it was removed."""
    with session.read() as s:
        booking_type_id = category_row(s, resource_type_id).booking_type_id
    before = _stored(session, booking_type_id)
    rules: list[Rule] = []
    placed: set[str] = set()
    wanted = _wanted(body)
    for rule in before:
        kind = rule["kind"]
        if not _ours(rule) or _limited(rule) or not _rejects(rule) or kind in placed:
            rules.append(rule)
        else:
            placed.add(kind)
            if (bounds := wanted[kind]) is not None:  # new bounds; what else Advanced set on it stays
                rules.append({**rule, "min": bounds.min, "max": bounds.max})
    for kind in KINDS:
        if kind not in placed and (bounds := wanted[kind]) is not None:
            rules.append(_rule(kind, bounds))
    if not any(r["kind"] == "plugin" and r.get("name") == QUALIFIED["name"] for r in rules):
        rules.append(dict(QUALIFIED))
    return _save(session, booking_type_id, before, rules)


def _items_of(session: SchedulerSession, resource_type_id: uuid.UUID, rules: Sequence[Rule]) -> set[str]:
    """Of the resources the notice and length rules name, those that are items of the category: one deleted, or moved
    to another type since, is not."""
    named = {id for rule in rules if _ours(rule) for id in rule.get("resource_ids") or ()}
    if not named:
        return set()
    with session.read() as s:
        found = s.scalars(
            select(Resource.id).where(
                Resource.id.in_([uuid.UUID(id) for id in named]), Resource.resource_type_id == resource_type_id
            )
        )
        return {str(id) for id in found}


def _without(
    rules: Sequence[Rule],
    gone: set[str],
    *,
    kinds: Sequence[str] | None = None,
    where: Callable[[Rule], bool] | None = None,
) -> list[Rule]:
    """The rules with the ids of `gone` taken out of the limited ones (of `kinds`, or every kind; those `where` holds
    for, or all); a limited rule left with none goes."""
    kept: list[Rule] = []
    for rule in rules:
        if not _limited(rule) or (kinds is not None and rule["kind"] not in kinds) or (where and not where(rule)):
            kept.append(rule)
            continue
        left = [id for id in rule["resource_ids"] if id not in gone]
        if left == rule["resource_ids"]:
            kept.append(rule)
        elif left:
            kept.append({**rule, "resource_ids": left})
    return kept


def put_item_rules(session: SchedulerSession, resource_id: uuid.UUID, body: RulesIn) -> BookingTypeOut:
    """An item's own notice and length rules on its category's booking type, in the write that is running, as the
    caller: out of the limited rules it was in, into one of the same bounds that has room, or a new one. Ids of
    resources that are gone, or no longer of the category, leave those rules too."""
    item, category = item_of(session, resource_id)
    before = _stored(session, category.booking_type_id)
    named = {id for rule in before if _ours(rule) for id in rule.get("resource_ids") or ()}
    gone = named - _items_of(session, category.resource_type_id, before)
    # Its own are the limited rules that refuse; one that only warns was set in Advanced and stays as it is.
    rules = _without(_without(before, gone, kinds=KINDS), {str(item.id)}, kinds=KINDS, where=_rejects)
    for kind, bounds in _wanted(body).items():
        if bounds is None:
            continue
        if any(r["kind"] == kind and str(item.id) in (r.get("resource_ids") or ()) for r in rules):
            raise RuleInAdvanced("the item has a rule of this kind set in Advanced", params={"kind": kind})
        index = next(
            (
                i
                for i, rule in enumerate(rules)
                if _limited(rule) and _same(rule, kind, bounds) and len(rule["resource_ids"]) < MAX_LIMITED
            ),
            None,
        )
        if index is None:
            rules.append(_rule(kind, bounds, [str(item.id)]))
        else:
            rules[index] = {**rules[index], "resource_ids": [*rules[index]["resource_ids"], str(item.id)]}
    return _save(session, category.booking_type_id, before, rules)


def prune_item(session: SchedulerSession, resource_id: uuid.UUID, *, kept: uuid.UUID | None = None) -> None:
    """A deleted resource's id out of every limited rule of the categories' booking types (as the plugin's handler,
    which may write them); with `kept`, a resource moved to that type: out of the other categories' rules, its own
    category's keep it. A rule left with none goes, since an empty list would make it everyone's. A booking type that
    can't be saved changed (a limited rule of a plugin no longer active) is logged and left as it is; the others are
    still pruned."""
    with session.read() as s:
        rows = s.execute(select(EquipmentCategoryRow.booking_type_id, EquipmentCategoryRow.resource_type_id))
        booking_type_ids = [booked for booked, kind in rows if kind != kept]
    gone = {str(resource_id)}
    with session.write():
        for booking_type_id in booking_type_ids:
            before = _stored(session, booking_type_id)
            rules = _without(before, gone)
            if rules == before:
                continue
            try:  # a joined write: one that fails leaves nothing of itself, and the rest carries on
                session.booking_types.update(booking_type_id, BookingTypePatch.model_validate({"rules": rules}))
            except SchedulerError as error:
                log.warning(
                    "resource %s stays named in booking type %s's rules: %s", resource_id, booking_type_id, error
                )
