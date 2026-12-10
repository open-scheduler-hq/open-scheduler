"""The check of a draft (part C plan, decision 9): the booking's, or the series', dry run as the person, without an
amount where none was answered so the type's default applies. Nothing is saved."""

import uuid
from typing import Any

from pydantic import BaseModel

from open_scheduler.errors import Conflict, Forbidden, SeriesRejected, ValidationFailed
from open_scheduler.schemas import AllocationIn, BookingIn, SeriesIn, UsageOut
from open_scheduler.service import SchedulerSession

from .draft import Draft

__all__ = ["CheckItem", "CheckOut", "WarningItem", "check_draft"]


class WarningItem(BaseModel):
    code: str
    params: dict[str, Any]


class CheckItem(BaseModel):
    code: str
    path: list[str | int]
    params: dict[str, Any]


class CheckOut(BaseModel):
    """`ok`: the booking (every occurrence) would save as it is. `usage`: a booking's quota use (a series has none)."""

    ok: bool
    warnings: list[WarningItem]
    usage: list[UsageOut]
    errors: list[CheckItem]


def _allocations(draft: Draft) -> list[AllocationIn]:
    return [AllocationIn.model_validate(item) for item in draft.resources]  # no `amount` key: the type's default


def _failed(errors: list[CheckItem]) -> CheckOut:
    return CheckOut(ok=False, warnings=[], usage=[], errors=errors)


def _conflict(error: Conflict) -> list[CheckItem]:
    if not error.conflicts:
        return [CheckItem(code=error.code, path=[], params=dict(error.params))]
    return [CheckItem(code=error.code, path=["resources"], params=conflict) for conflict in error.conflicts]


def check_draft(session: SchedulerSession, draft: Draft) -> CheckOut:
    common: dict[str, Any] = {
        "booking_type_id": uuid.UUID(draft.booking_type_id),
        "start": draft.start,
        "end": draft.end,
        "resources": _allocations(draft),
        "description": draft.description,
        "tentative": draft.tentative,
    }
    try:
        if draft.rule is None:
            written = session.bookings.create(BookingIn(**common), dry_run=True)
            warnings = [WarningItem(code=w.code, params=w.params) for w in written.warnings]
            return CheckOut(ok=True, warnings=warnings, usage=written.usage or [], errors=[])
        series = session.series.create(SeriesIn(**common, rule=draft.rule), dry_run=True)
        seen: set[str] = set()
        warnings: list[WarningItem] = []
        for booking in series.bookings:
            for warning in booking.warnings:
                key = f"{warning.code}{sorted(warning.params.items())}"
                if key not in seen:
                    seen.add(key)
                    warnings.append(WarningItem(code=warning.code, params=warning.params))
        return CheckOut(ok=True, warnings=warnings, usage=[], errors=[])
    except ValidationFailed as error:
        return _failed([CheckItem(code=i.code, path=list(i.path), params=dict(i.params)) for i in error.issues])
    except Conflict as error:
        return _failed(_conflict(error))
    except SeriesRejected as error:
        problem = error.occurrences[0].problem
        if problem.errors:
            return _failed([CheckItem(code=i.code, path=i.path, params=i.params) for i in problem.errors])
        if problem.conflicts:
            return _failed([CheckItem(code=problem.code, path=["resources"], params=c) for c in problem.conflicts])
        return _failed([CheckItem(code=problem.code, path=[], params=problem.params)])
    except Forbidden as error:
        return _failed([CheckItem(code=error.code, path=[], params=dict(error.params))])
