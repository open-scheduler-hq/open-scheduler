"""Leave types (M10 spec §5.2): matching the wizard's list to the preset types, adding a type so that the other leave
types' rules count it, and moving a type in or out of the allowance."""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Final, TypeVar, cast

from pydantic import BaseModel

from open_scheduler.errors import SchedulerError
from open_scheduler.schemas import BookingTypeCopyIn, BookingTypeOut, BookingTypePatch, QuotaPatch
from open_scheduler.service import SchedulerSession

from .presets import PRESET_REFS, fold, preset_names

RuleT = TypeVar("RuleT", bound=BaseModel)

__all__ = ["LeaveTypePlan", "add_leave_type", "leave_types", "match_leave_types", "set_counts"]


@dataclass(frozen=True)
class LeaveTypePlan:
    """What the wizard's list does to the four preset types (by their ref): `kept`, `renamed` (ref → new name),
    `archived`; and the names of the types to `add`."""

    kept: tuple[str, ...] = ()
    renamed: dict[str, str] = field(default_factory=dict[str, str])
    archived: tuple[str, ...] = ()
    added: tuple[str, ...] = ()


NEVER_RENAMED: Final = frozenset({"sick"})
"""Presets never renamed by position: Sick leave is private and needs no approval, which another type mustn't
inherit."""


def match_leave_types(names: Sequence[str]) -> LeaveTypePlan:
    """An entry equal (trimmed, case folded) to a preset's name in any language keeps that preset; a preset none of
    whose names is listed, with an unmatched entry at its own position in a list of at least four entries (one edited in
    place), is renamed to it — a shorter list renames nothing, so removing a type never turns another into it, and
    Sick leave is never renamed (`NEVER_RENAMED`); the other unmatched entries are added; presets neither kept nor
    renamed are archived. Blank and repeated entries count once."""
    entries: list[str] = []
    for name in names:
        clean = " ".join(name.split())
        if clean and fold(clean) not in {fold(e) for e in entries}:
            entries.append(clean)
    kept: list[str] = []
    matched: set[int] = set()
    for index, ref in enumerate(PRESET_REFS):
        found = [i for i, entry in enumerate(entries) if fold(entry) in preset_names(index)]
        if found:
            kept.append(ref)
            matched.add(found[0])
    renamed: dict[str, str] = {}
    for index, ref in enumerate(PRESET_REFS):
        aligned = len(entries) >= len(PRESET_REFS)  # a shorter list was cut, not edited in place: no renames
        if aligned and ref not in kept and ref not in NEVER_RENAMED and index not in matched:
            renamed[ref] = entries[index]
            matched.add(index)
    archived = tuple(ref for ref in PRESET_REFS if ref not in kept and ref not in renamed)
    added = tuple(entry for i, entry in enumerate(entries) if i not in matched)
    return LeaveTypePlan(tuple(kept), renamed, archived, added)


def leave_types(session: SchedulerSession, workspace_id: uuid.UUID) -> list[BookingTypeOut]:
    """The workspace's booking types of the kind `leave`, archived ones included."""
    found = session.booking_types.list(workspace_id, limit=100).items
    return [t for t in found if t.kind == "leave"]


def add_leave_type(
    session: SchedulerSession,
    workspace_id: uuid.UUID,
    name: str,
    *,
    counts: bool = False,
    approval: bool = True,
    half_days: bool = True,
    private: bool = False,
) -> BookingTypeOut:
    """A leave type copied from Unpaid leave with these settings, counted by the other leave types' overlap and "at
    most N of a team away" rules wherever those count Unpaid leave (a copy keeps only its original's lists); with
    `counts`, the allowance counts it too."""
    types = leave_types(session, workspace_id)
    (base,) = [t for t in types if t.external_id == "products.leave.unpaid"] or types[:1]
    made = session.booking_types.copy(base.id, BookingTypeCopyIn(name=name, archived=False))
    rules = [_joined(r, base.id, made.id) for r in made.rules]
    patch = BookingTypePatch(
        rules=rules,
        approval="required" if approval else "none",
        granularity="half_day" if half_days else "day",
        privacy="private" if private else "public",
    )
    made = session.booking_types.update(made.id, patch)
    for other in types:
        if other.id != made.id and any(_counts(r, base.id) for r in other.rules):
            changed = [_joined(r, base.id, made.id) for r in other.rules]
            session.booking_types.update(other.id, BookingTypePatch(rules=changed))
    if counts:
        set_counts(session, workspace_id, made.id, True)
    return session.booking_types.get(made.id)


def _joined(rule: RuleT, base_id: uuid.UUID, added: uuid.UUID) -> RuleT:
    """The rule with `added` in its list of types where it lists `base_id`, else as it is."""
    ids = getattr(rule, "booking_type_ids", None)
    if not isinstance(ids, list) or base_id not in ids:
        return rule
    return rule.model_copy(update={"booking_type_ids": [*cast(list[uuid.UUID], ids), added]})


def _counts(rule: object, type_id: uuid.UUID) -> bool:
    ids = getattr(rule, "booking_type_ids", None)
    return isinstance(ids, list) and type_id in ids


def set_counts(session: SchedulerSession, workspace_id: uuid.UUID, booking_type_id: uuid.UUID, counts: bool) -> None:
    """Move the type in or out of the vacation quota's types (spec §5.2's "counts against the allowance")."""
    found = session.quotas.list(workspace_id, external_id="products.leave.vacation_days", limit=1).items
    if not found:
        raise NoLeaveQuota("Leave's vacation quota is gone")
    quota = found[0]
    ids = [i for i in quota.booking_type_ids if i != booking_type_id]
    if counts:
        ids.append(booking_type_id)
    if not ids:
        raise LastCountedType("the vacation quota needs at least one type that counts against it")
    if ids != list(quota.booking_type_ids):
        session.quotas.update(quota.id, QuotaPatch(booking_type_ids=ids))


class LastCountedType(SchedulerError):
    status = 409
    default_code = "products.leave_last_counted_type"


class NoLeaveQuota(SchedulerError):
    status = 409
    default_code = "products.leave_quota_gone"


class NotALeaveType(SchedulerError):
    status = 404
    default_code = "products.not_a_leave_type"
