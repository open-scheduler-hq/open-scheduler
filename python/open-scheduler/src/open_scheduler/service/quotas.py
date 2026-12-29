"""Quota, grant and allowance operations, balances and recomputing (M2 spec §6). Writes need `quota.write` (M10 spec
§3.1; `workspace.admin` on the quota's workspace by default) and lock the quota's row; reads need `workspace.view`.

Subjects follow the quota's `per`: a resource id of the tenant (stored in its canonical form), a user id (1–255
characters), a group the quota covers (one of its `group_ids`), or "" for `per: workspace`.
"""

import copy as deep
import uuid
from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from datetime import date, datetime
from functools import partial
from typing import Any

import sqlalchemy as sa
from pydantic import BaseModel
from sqlalchemy import delete, select

from ..engine.carry import check_expiry
from ..engine.counted_days import ALWAYS, cut_from, with_days_from
from ..engine.fields import Issue
from ..engine.localtime import at, local_date, zone
from ..engine.quotas import QuotaPeriod, period_of
from ..errors import InvalidState
from ..hooks import Write, WriteOp
from ..schemas import (
    EARLIEST_DATE,
    LATEST_DATE,
    BalanceOut,
    BookingTypeOut,
    CarryOverIn,
    CarryOverOut,
    CarryOverRunIn,
    Page,
    ProRateIn,
    QuotaAllowanceIn,
    QuotaAllowanceOut,
    QuotaAllowancePatch,
    QuotaCopyIn,
    QuotaGrantIn,
    QuotaGrantOut,
    QuotaGrantPatch,
    QuotaIn,
    QuotaOut,
    QuotaPatch,
    QuotaRecomputeIn,
    QuotaRecomputeOut,
    _Patch,  # pyright: ignore[reportPrivateUsage]
)
from ..storage.models import (
    Booking,
    BookingResource,
    BookingType,
    Quota,
    QuotaAllowance,
    QuotaGrant,
    QuotaUsage,
    Resource,
    Workspace,
    WorkspaceNode,
)
from ..storage.tenant import OSSession
from . import counted_people, events
from .batches import in_batches
from .context import (
    Context,
    check_filters,
    check_limit,
    decode_text_cursor,
    encode_text_cursor,
    ensure_external_id_free,
    get_or_404,
    lookup,
    paginate,
    raise_issues,
)
from .convert import (
    booking_type_out,
    carry_over_in,
    carry_over_stored,
    counted_days_in,
    counted_days_out,
    counted_days_stored,
    quota_allowance_out,
    quota_grant_out,
    quota_out,
    workspace_out,
)
from .names import name_groups
from .person_groups import AskedGroups, Counted, require_group_lookup
from .private_days import GrantDays, PrivateDays, grant_days, period_days, private_days
from .quota_usage import counted_bookings, recount, subject_balances
from .visibility import Visibility, subject_users
from .write_targets import changed_keys

__all__ = ["QuotaAllowances", "QuotaGrants", "Quotas", "remove_group"]

_COLUMNS = {"metadata": "meta"}
_FIXED = ("unit", "per", "weight")
_GRANT_WINDOW = ("valid_from", "valid_until")
_MONTH_RULES = ("full_months", "months_15")
_MONTH_PERIODS = ("year", "quarter", "month")
_HOURS = ("hours", "working_hours")
_NO_SYNC = {"synchronize_session": False}


def _type_issues(s: OSSession, workspace_id: uuid.UUID, ids: Sequence[uuid.UUID]) -> list[Issue]:
    """Each type must be a type of the workspace."""
    found = set(
        s.scalars(select(BookingType.id).where(BookingType.workspace_id == workspace_id, BookingType.id.in_(ids)))
    )
    return [
        Issue("reference.not_found", ("booking_type_ids", position), {"id": str(id)})
        for position, id in enumerate(ids)
        if id not in found
    ]


def _settings_issues(
    unit: str, per: str, period: str, carry_over: CarryOverIn | None, pro_rate: ProRateIn | None, weight: str
) -> list[Issue]:
    """The quota's settings over time, checked together (M8 spec §4)."""
    issues: list[Issue] = []
    if weight == "share" and unit not in _HOURS:
        issues.append(Issue("value.invalid", ("weight",), {"reason": "weight_unit"}))
    if carry_over is not None:
        if period == "none":
            issues.append(Issue("value.invalid", ("carry_over",), {"reason": "carry_over_period"}))
        if carry_over.expires_after is not None:
            try:
                check_expiry(carry_over.expires_after)
            except ValueError:
                issues.append(Issue("value.invalid", ("carry_over", "expires_after"), {"reason": "expiry"}))
    if pro_rate is not None:
        if per != "resource":
            issues.append(Issue("value.invalid", ("pro_rate",), {"reason": "pro_rate_per"}))
        elif period == "none" or (pro_rate.by in _MONTH_RULES and period not in _MONTH_PERIODS):
            issues.append(Issue("value.invalid", ("pro_rate",), {"reason": "pro_rate_period"}))
        if pro_rate.start_field is None and pro_rate.end_field is None:
            issues.append(Issue("value.invalid", ("pro_rate",), {"reason": "pro_rate_fields"}))
        elif pro_rate.start_field == pro_rate.end_field:
            issues.append(Issue("value.invalid", ("pro_rate", "end_field"), {"reason": "pro_rate_fields"}))
    return issues


def _group_issues(per: str, group_ids: Sequence[str]) -> list[Issue]:
    """A quota per group names the groups it covers, and no other quota names any (M8 spec §14.9)."""
    if per == "group" and not group_ids:
        return [Issue("value.invalid", ("group_ids",), {"reason": "groups_required"})]
    if per != "group" and group_ids:
        return [Issue("value.invalid", ("group_ids",), {"reason": "groups_only_per_group"})]
    return []


def _quota_prototype_issues(
    s: OSSession, workspace_id: uuid.UUID, ids: Sequence[uuid.UUID], prototype: bool, own_id: uuid.UUID | None
) -> list[Issue]:
    """A prototype quota (M10 spec §3.6) counts exactly one booking type, a prototype, which no other prototype quota
    counts. Read under the workspace's quota counting lock."""
    if not prototype:
        return []
    refused = [Issue("value.invalid", ("prototype",), {"reason": "prototype_quota"})]
    if len(set(ids)) != 1:
        return refused
    [only] = set(ids)
    type_ = s.get(BookingType, only)
    if type_ is None or type_.workspace_id != workspace_id or not type_.prototype:
        return refused
    others = select(Quota).where(Quota.workspace_id == workspace_id, Quota.prototype.is_(True))
    if own_id is not None:
        others = others.where(Quota.id != own_id)
    if any(str(only) in q.booking_type_ids for q in s.scalars(others)):
        return refused
    return []


def _pro_rate_in(stored: dict[str, Any] | None) -> ProRateIn | None:
    return None if stored is None else ProRateIn.model_validate(stored)


def _subject(s: OSSession, quota: Quota, subject: str, path: tuple[str | int, ...]) -> tuple[str, list[Issue]]:
    """`subject` in its stored form, and what's wrong with it for this quota."""
    [(stored, issues)] = _subjects(s, quota, [subject], path)
    return stored, issues


def _subjects(
    s: OSSession, quota: Quota, subjects: Sequence[str], path: tuple[str | int, ...]
) -> list[tuple[str, list[Issue]]]:
    """`_subject` of each, in their order, read together."""
    there: set[uuid.UUID] = set()
    if quota.per == "resource":
        for ids in in_batches(id for subject in subjects if (id := _as_uuid(subject)) is not None):
            there.update(s.scalars(select(Resource.id).where(Resource.id.in_(ids))))
    return [_stored_subject(quota, subject, path, there) for subject in subjects]


def _stored_subject(
    quota: Quota, subject: str, path: tuple[str | int, ...], there: Collection[uuid.UUID]
) -> tuple[str, list[Issue]]:
    if "\x00" in subject:  # query parameters reach here unchecked; PostgreSQL text can't hold NUL
        return subject, [Issue("value.invalid", path, {"reason": "nul_character"})]
    match quota.per:
        case "resource":
            id = _as_uuid(subject)
            return (subject, [Issue("reference.not_found", path)]) if id not in there else (str(id), [])
        case "user":
            return subject, [] if subject else [Issue("value.invalid", path, {"reason": "subject"})]
        case "group":
            covered = subject in quota.group_ids
            return subject, [] if covered else [Issue("value.invalid", path, {"reason": "group_not_covered"})]
        case _:
            return subject, [Issue("value.invalid", path, {"reason": "subject"})] if subject else []


def _as_uuid(subject: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(subject)
    except ValueError:
        return None


def _filter_subject(quota: Quota, subject: str) -> str:
    """A subject to filter by: resource ids in their stored form, anything else as given."""
    id = _as_uuid(subject) if quota.per == "resource" else None
    return subject if id is None else str(id)


def _days_after(
    stored: Mapping[str, list[list[str | None]]], left: Iterable[str], joined: Iterable[str], since: date | None
) -> dict[str, list[list[str | None]]]:
    """A quota's `counted_days` once these types left and joined it as of `since` (None: for all time). One that counts
    always needs none, and neither does one that counts on no day any more."""
    days = counted_days_in(stored)
    for id in left:
        days[id] = cut_from(days.get(id, ALWAYS), since)
    for id in joined:
        days[id] = with_days_from(days.get(id, ()), since)
    return counted_days_stored({id: spans for id, spans in days.items() if spans and spans != ALWAYS})


def _counting(quota: QuotaOut, types: Iterable[str], days: Mapping[str, list[list[str | None]]]) -> QuotaOut:
    """The quota as if it counted these types on these `counted_days`."""
    return quota.model_copy(
        update={"booking_type_ids": [uuid.UUID(id) for id in types], "counted_days": counted_days_out(days)}
    )


def _first_shown(
    visibility: Visibility, quota: QuotaOut, ordered: Sequence[str], limit: int, private: Callable[[str], bool]
) -> tuple[list[str], bool]:
    """The first `limit` of `ordered` whose numbers the user may see (M3 spec §4.5), and whether more follow. Subjects
    are asked about a page at a time, so a page is still full when some are left out. `private`: whether a subject's
    numbers tell about private bookings."""
    shown: list[str] = []
    for start in range(0, len(ordered), limit + 1):
        chunk = ordered[start : start + limit + 1]
        allowed = visibility.quota_subjects(quota, chunk, private)
        shown.extend(subject for subject in chunk if subject in allowed)
        if len(shown) > limit:
            break
    return shown[:limit], len(shown) > limit


class _ShownRows:
    """Which grants or allowances of a list the user may see (M3 spec §4.5): a grant that tells about private bookings
    needs another right than one that doesn't, and each batch's subjects are asked at once, for each of the two."""

    def __init__(
        self, visibility: Visibility, quota: QuotaOut, private: Callable[[QuotaGrant | QuotaAllowance], bool] | None
    ) -> None:
        """`private`: whether a row tells about private bookings; None without a host, who sees everything."""
        self._visibility, self._quota, self._private = visibility, quota, private
        self._shown: set[uuid.UUID] = set()

    def prime(self, rows: Sequence[QuotaGrant] | Sequence[QuotaAllowance]) -> None:
        told: dict[bool, list[QuotaGrant | QuotaAllowance]] = {}
        for row in rows:
            told.setdefault(self._private is not None and self._private(row), []).append(row)
        for private, some in told.items():
            allowed = self._visibility.quota_subjects(
                self._quota, [row.subject for row in some], lambda _, p=private: p
            )
            self._shown.update(row.id for row in some if row.subject in allowed)

    def keep(self, item: QuotaGrantOut | QuotaAllowanceOut) -> bool:
        return item.id in self._shown


class _QuotaAccess:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def _readable(self, s: OSSession, quota_id: uuid.UUID) -> Quota:
        quota = get_or_404(s, Quota, quota_id)
        workspace = get_or_404(s, Workspace, quota.workspace_id)
        self._ctx.authorize("workspace.view", workspace_out(workspace))
        return quota

    def _quota_write(
        self,
        s: OSSession,
        quota: Quota,
        *,
        op: WriteOp,
        body: object | None,
        part_of_quota: bool,
        part: QuotaGrantOut | QuotaAllowanceOut | None,
        counted: tuple[BookingTypeOut, ...] | None = None,
        source_counted: tuple[BookingTypeOut, ...] = (),
    ) -> Write:
        """The target of `quota.write` (M10 spec §3.1): the quota, or a grant or an allowance of it (`part_of_quota`;
        `part` None for a create), the keys that change, and the types the quota counts as it would be saved. A copy
        gives `counted`, the type the copy would count, and `source_counted`, the prototype's."""
        stored = quota_out(quota)
        ids: Sequence[object] = list(quota.booking_type_ids)
        if not part_of_quota and isinstance(body, QuotaPatch) and "booking_type_ids" in body.model_fields_set:
            ids = list(body.booking_type_ids or [])
        record: BaseModel | None = part if part_of_quota else stored
        if op == "update" and isinstance(body, _Patch) and record is not None:
            changes = changed_keys(body.changes(), record)
        elif op in ("create", "copy") and isinstance(body, BaseModel):
            changes = frozenset(body.model_fields_set)
        else:
            changes = frozenset[str]()
        return Write(
            op=op,
            record=record,
            body=body,
            changes=changes,
            workspace_id=quota.workspace_id,
            quota=stored if part_of_quota else None,
            counted=types_out(s, ids) if counted is None else counted,
            source_counted=source_counted,
        )

    def _writable(
        self,
        s: OSSession,
        quota_id: uuid.UUID,
        *,
        op: WriteOp,
        body: object | None,
        part_of_quota: bool,
        part: QuotaGrantOut | QuotaAllowanceOut | None = None,
        counting: bool = False,
        counted: tuple[BookingTypeOut, ...] | None = None,
        more: Sequence[object] = (),
    ) -> Quota:
        """The quota, authorized for `quota.write` (M10 spec §3.1), locked, read again, and authorized again as it is
        now. `counting`: the write changes which types are counted, so it first holds its workspace's quota counting
        exclusive (`Database.lock_quota_counting`). `more`: the other bodies of a write of several parts, each asked
        about like `body`."""
        quota = get_or_404(s, Quota, quota_id)
        get_or_404(s, Workspace, quota.workspace_id)
        ask = partial(self._quota_write, s, op=op, part_of_quota=part_of_quota, part=part)
        if op == "copy":
            ask = partial(ask, source_counted=types_out(s, quota.booking_type_ids))

        def authorize() -> None:
            types = types_out(s, quota.booking_type_ids) if more else counted  # read once for all of them
            for each in (body, *more):
                self._ctx.authorize("quota.write", ask(quota, body=each, counted=types))

        authorize()
        if counting:
            self._ctx.db.lock_quota_counting(s, quota.workspace_id, exclusive=True)
        self._ctx.db.lock_quotas(s, [quota.id])
        s.refresh(quota)
        authorize()
        return quota

    def _require_subject(
        self, s: OSSession, quota: Quota, subject: str, private: Callable[[PrivateDays], bool]
    ) -> None:
        self._require_subjects(s, quota, [subject], private)

    def _require_subjects(
        self, s: OSSession, quota: Quota, subjects: Sequence[str], private: Callable[[PrivateDays], bool]
    ) -> None:
        """403 unless the user may see the subjects' numbers of the quota (M3 spec §4.5): reading a grant or an
        allowance, and writing one, since nobody changes what they can't see (§4.2). `private`: whether what is read or
        written tells about private bookings."""
        visibility, shown = Visibility(self._ctx, s), quota_out(quota)
        days = visibility.private_days(shown)
        visibility.require_quota_subjects(shown, subjects, lambda _: private(days))

    def _require_grant(self, s: OSSession, quota: Quota, subject: str, *windows: GrantDays) -> None:
        """`_require_subject` for a grant that holds, or would hold, in these days."""
        self._require_subject(s, quota, subject, lambda days: any(days.grant(window) for window in windows))

    def _require_allowance(self, s: OSSession, quota: Quota, subject: str) -> None:
        self._require_subject(s, quota, subject, self._tells_from_now(s, quota))

    def _tells_from_now(self, s: OSSession, quota: Quota) -> Callable[[PrivateDays], bool]:
        """Whether a private type counts in the quota's current period or later: an allowance says nothing of the ones
        before, whenever it started."""
        today = local_date(self._ctx.now(), zone(get_or_404(s, Workspace, quota.workspace_id).time_zone))
        first, _ = period_days(quota, today)
        return lambda days: days.count((first, None))

    def _shown_rows(self, s: OSSession, quota: Quota, subject: str | None) -> tuple[str | None, _ShownRows]:
        """A list's `subject` filter in its stored form, and what keeps the rows the user may see. Naming a subject
        whose allowance they may not see is 403 (M3 spec §4.5); a grant of an earlier time that they may not see is
        left out, as in a list of everyone's."""
        visibility, shown = Visibility(self._ctx, s), quota_out(quota)
        days, from_now = visibility.private_days(shown), self._tells_from_now(s, quota)
        stored = None if subject is None else _filter_subject(quota, subject)
        if stored is not None:
            visibility.require_quota_subject(shown, stored, lambda _: from_now(days))

        def private(row: QuotaGrant | QuotaAllowance) -> bool:
            return days.grant(grant_days(row)) if isinstance(row, QuotaGrant) else from_now(days)

        return stored, _ShownRows(visibility, shown, None if self._ctx.hooks is None else private)


class Quotas(_QuotaAccess):
    def get(self, id: uuid.UUID) -> QuotaOut:
        with self._ctx.read() as s:
            return quota_out(self._readable(s, id))

    def create(self, data: QuotaIn, *, counts_from: date | None = None) -> QuotaOut:
        """A new quota counts the active bookings of its types that already exist. With `counts_from`, it counts its
        types from that day on only, also whenever it counts again (`QuotaOut.counted_days`)."""

        def target(s: OSSession) -> Write:  # M10 spec §3.1
            return Write(
                op="create",
                record=None,
                body=data,
                changes=frozenset(data.model_fields_set),
                workspace_id=data.workspace_id,
                counted=types_out(s, data.booking_type_ids),
            )

        def whom(s: OSSession) -> Counted:
            if data.per != "group" or s.get(Workspace, data.workspace_id) is None:
                return Counted()
            self._ctx.authorize("quota.write", target(s))  # who may not make it doesn't set the host to work
            return counted_people.of_bookings(s, data.workspace_id, data.booking_type_ids)

        asked = AskedGroups(self._ctx, whom)
        with self._ctx.write() as s:
            asked.bring(s)
            issues: list[Issue] = []
            workspace = lookup(s, Workspace, data.workspace_id, ("workspace_id",), issues)
            raise_issues(issues)
            assert workspace is not None
            self._ctx.authorize("quota.write", target(s))
            # The bookings being written now count too: they finish first, and later ones see the quota.
            self._ctx.db.lock_quota_counting(s, workspace.id, exclusive=True)
            raise_issues(
                [
                    *_type_issues(s, workspace.id, data.booking_type_ids),
                    *_settings_issues(data.unit, data.per, data.period, data.carry_over, data.pro_rate, data.weight),
                    *_group_issues(data.per, data.group_ids),
                    *_quota_prototype_issues(s, workspace.id, data.booking_type_ids, data.prototype, None),
                ]
            )
            if data.per == "group":
                require_group_lookup(self._ctx)
            ensure_external_id_free(s, Quota, data.external_id)
            types = [str(id) for id in data.booking_type_ids]
            quota = Quota(
                workspace_id=workspace.id,
                name=data.name,
                booking_type_ids=types,
                counted_days=_days_after({}, (), types, counts_from),
                unit=data.unit,
                per=data.per,
                group_ids=list(dict.fromkeys(data.group_ids)),
                period=data.period,
                year_start_month=data.year_start_month,
                allowance=data.allowance,
                on_exceed=data.on_exceed,
                carry_over=carry_over_stored(data.carry_over),
                pro_rate=None if data.pro_rate is None else data.pro_rate.model_dump(mode="json"),
                weight=data.weight,
                balances=data.balances,
                prototype=data.prototype,
                description=data.description,
                meta=data.metadata,
                external_id=data.external_id,
            )
            s.add(quota)
            s.flush()
            recount(self._ctx, s, quota, counted_bookings(quota, zone(workspace.time_zone)))
            s.flush()
            out = quota_out(quota)
            events.created(s, "quota", out, workspace_id=quota.workspace_id)
            return out

    def update(self, id: uuid.UUID, patch: QuotaPatch, *, counts_from: date | None = None) -> QuotaOut:
        """A change of `booking_type_ids` drops the usage of the types that left and counts the active bookings of the
        types that joined, with today's calendars; a change of `group_ids` does the same with the groups, by today's
        members, and keeps the grants and allowances of a group that left, for when it's back (M8 spec §14.9). Nothing
        is checked again (M2 spec §6.4). With `counts_from`, the types join or leave as of that day: their usage before
        it stays as it was, so an earlier period's balance and what it carried over don't change, and the quota keeps
        the days (`QuotaOut.counted_days`), so whatever is counted later counts by them too."""
        changes = patch.changes()

        def whom(s: OSSession, quota: Quota) -> Counted:
            types, groups = set(quota.booking_type_ids), set(quota.group_ids)
            anew = {str(t) for t in changes.get("booking_type_ids", types)} - types
            if set(changes.get("group_ids", groups)) - groups:
                anew.update(quota.counted_type_ids)
            return counted_people.of_bookings(s, quota.workspace_id, map(uuid.UUID, anew)) if anew else Counted()

        asked = self._asked(id, whom, op="update", body=patch)
        with self._ctx.write() as s:
            asked.bring(s)
            counting = bool(changes.keys() & {"booking_type_ids", "prototype"})  # the prototype check reads the others
            quota = self._writable(s, id, op="update", body=patch, part_of_quota=False, counting=counting)
            before_out = quota_out(quota)
            types_after = {str(t) for t in changes.get("booking_type_ids", quota.booking_type_ids)}
            left, joined = set(quota.booking_type_ids) - types_after, types_after - set(quota.booking_type_ids)
            after = before_out
            if left or joined:
                changes["counted_days"] = _days_after(quota.counted_days, left, joined, counts_from)
                after = _counting(before_out, types_after, changes["counted_days"])
            if "carry_over" in changes:
                after = after.model_copy(update={"carry_over": changes["carry_over"]})
            if after is not before_out and Visibility(self._ctx, s).publishes_quota(before_out, after):
                # Taking the last private type out shows every subject's numbers (M3 spec §4.5, §4.8), and turning
                # carry-over off those of the periods after it.
                workspace = get_or_404(s, Workspace, quota.workspace_id)
                self._ctx.authorize("workspace.view_private", workspace_out(workspace))
            issues = [
                Issue("value.invalid", (name,), {"reason": "fixed"})
                for name in _FIXED
                if name in changes and changes[name] != getattr(quota, name)
            ]
            if "booking_type_ids" in changes:
                issues.extend(_type_issues(s, quota.workspace_id, changes["booking_type_ids"]))
            if "group_ids" in changes:
                changes["group_ids"] = list(dict.fromkeys(changes["group_ids"]))
                issues.extend(_group_issues(quota.per, changes["group_ids"]))
            if changes.keys() & {"booking_type_ids", "prototype"}:
                ids = changes.get("booking_type_ids", [uuid.UUID(t) for t in quota.booking_type_ids])
                prototype = changes.get("prototype", quota.prototype)
                issues.extend(_quota_prototype_issues(s, quota.workspace_id, ids, prototype, quota.id))
            moved = [
                name
                for name in ("period", "year_start_month")
                if name in changes and changes[name] != getattr(quota, name)
            ]
            if moved and s.scalar(
                select(QuotaGrant.id)
                .where(QuotaGrant.quota_id == quota.id, QuotaGrant.carried_from.is_not(None))
                .limit(1)
            ):
                # Carried grants belong to the periods they were made for: other periods would mismatch them, and the
                # hourly run would fail or carry twice. Remove them first.
                issues.extend(Issue("value.invalid", (name,), {"reason": "carried"}) for name in moved)
            if {"period", "carry_over", "pro_rate"} & changes.keys():
                issues.extend(
                    _settings_issues(
                        quota.unit,
                        quota.per,
                        changes.get("period", quota.period),
                        changes["carry_over"] if "carry_over" in changes else carry_over_in(quota.carry_over),
                        changes["pro_rate"] if "pro_rate" in changes else _pro_rate_in(quota.pro_rate),
                        quota.weight,
                    )
                )
            raise_issues(issues)
            if changes.get("group_ids"):
                require_group_lookup(self._ctx)
            if "external_id" in changes:
                ensure_external_id_free(s, Quota, changes["external_id"], quota.id)
            groups_before = set(quota.group_ids)
            for name, value in changes.items():
                if name in _FIXED:
                    continue
                if name == "booking_type_ids":
                    value = [str(item) for item in value]
                elif name == "carry_over":
                    value = carry_over_stored(value)
                elif name == "pro_rate":
                    value = None if value is None else value.model_dump(mode="json")
                setattr(quota, _COLUMNS.get(name, name), value)
            s.flush()
            tz = zone(get_or_404(s, Workspace, quota.workspace_id).time_zone)
            if left or joined:
                if left:
                    of_left = select(Booking.id).where(Booking.booking_type_id.in_([uuid.UUID(t) for t in left]))
                    gone = delete(QuotaUsage).where(QuotaUsage.quota_id == quota.id, QuotaUsage.booking_id.in_(of_left))
                    if counts_from is not None:
                        gone = gone.where(QuotaUsage.date >= counts_from)
                    s.execute(gone.execution_options(**_NO_SYNC))
                if joined:
                    recount(self._ctx, s, quota, counted_bookings(quota, tz, joined), since=counts_from)
                s.flush()
            if "group_ids" in changes:
                groups_after = set(quota.group_ids)
                if gone_groups := groups_before - groups_after:
                    s.execute(
                        delete(QuotaUsage)
                        .where(QuotaUsage.quota_id == quota.id, QuotaUsage.subject.in_(gone_groups))
                        .execution_options(**_NO_SYNC)
                    )
                if new_groups := groups_after - groups_before:
                    recount(self._ctx, s, quota, counted_bookings(quota, tz), subjects=new_groups)
                s.flush()
            out = quota_out(quota)
            events.updated(s, "quota", before_out, out, workspace_id=quota.workspace_id)
            return out

    def copy(self, id: uuid.UUID, data: QuotaCopyIn) -> QuotaOut:
        """A copy of a prototype quota counting one booking type of its kind, named after it (M10 spec §3.6): every
        setting of the prototype, with `allowance` where given. It counts the type's active bookings at once."""

        def whom(s: OSSession, quota: Quota) -> Counted:
            return counted_people.of_bookings(s, quota.workspace_id, [data.booking_type_id])

        asked = self._asked(id, whom, op="copy", body=data, counting=[data.booking_type_id])
        with self._ctx.write() as s:
            asked.bring(s)
            found = s.scalar(select(BookingType).where(BookingType.id == data.booking_type_id))
            target_out = () if found is None else (booking_type_out(found),)
            quota = self._writable(s, id, op="copy", body=data, part_of_quota=False, counting=True, counted=target_out)
            at = ("booking_type_id",)
            if not quota.prototype:
                raise_issues([Issue("value.invalid", (), {"reason": "not_a_prototype"})])
            if found is None or found.workspace_id != quota.workspace_id:
                raise_issues([Issue("reference.not_found", at, {"id": str(data.booking_type_id)})])
            assert found is not None
            source = types_out(s, quota.booking_type_ids)
            if found.prototype:
                raise_issues([Issue("value.invalid", at, {"reason": "prototype_quota"})])
            if {t.kind for t in source} != {found.kind}:
                raise_issues([Issue("value.invalid", at, {"reason": "other_kind"})])
            ensure_external_id_free(s, Quota, data.external_id)
            kept = {
                c.key: deep.deepcopy(getattr(quota, c.key))
                for c in sa.inspect(Quota).column_attrs
                if c.key not in _NOT_COPIED
            }
            made = Quota(**kept, prototype=False, external_id=data.external_id)
            made.name = found.name
            made.booking_type_ids = [str(found.id)]
            if "allowance" in data.model_fields_set:
                made.allowance = data.allowance
            s.add(made)
            s.flush()
            tz = zone(get_or_404(s, Workspace, made.workspace_id).time_zone)
            recount(self._ctx, s, made, counted_bookings(made, tz))
            s.flush()
            out = quota_out(made)
            events.created(s, "quota", out, workspace_id=made.workspace_id)
            return out

    def delete(self, id: uuid.UUID) -> None:
        """Deleting a quota deletes its grants, allowances and usage."""
        with self._ctx.write() as s:
            # Holding the counting, as creating one does: one write may delete a quota and make another count its type.
            quota = self._writable(s, id, op="delete", body=None, part_of_quota=False, counting=True)
            # Its grants, allowances and usage go with it: only its own event (M3 spec §5.2).
            events.deleted(s, "quota", quota_out(quota), workspace_id=quota.workspace_id)
            for model in (QuotaUsage, QuotaGrant, QuotaAllowance):
                s.execute(delete(model).where(model.quota_id == quota.id).execution_options(**_NO_SYNC))
            s.delete(quota)

    def hold_counting(self, workspace_id: uuid.UUID, *, exclusive: bool = True) -> None:
        """Hold what the workspace's quotas count still until this write ends, for a plugin whose write reads that
        before it changes it: bookings being written finish first, and later ones wait. Not `exclusive`: for one that
        only changes bookings, which others may meanwhile. Inside `write()`, before any quota of the workspace is
        locked or written."""
        with self._ctx.write() as s:
            self._ctx.db.lock_quota_counting(s, workspace_id, exclusive=exclusive)

    def tells_private(
        self, id: uuid.UUID, *, day: date | None = None, later: bool = False, subject: str | None = None
    ) -> bool:
        """Whether the quota's numbers of the period that contains `day` (default: today in the workspace's zone), and
        with `later` also those of every later one, tell about private bookings: `subject`'s, or anybody's without one.
        For a plugin about to say some of them: whoever may not see private data in the workspace
        (`workspace.view_private`) must not get them (M3 spec §4.5)."""
        with self._ctx.read() as s:
            quota = self._readable(s, id)
            if day is None:
                day = local_date(self._ctx.now(), zone(get_or_404(s, Workspace, quota.workspace_id).time_zone))
            first, last = period_days(quota, day)
            return private_days(s, quota).period((first, None if later else last), subject)

    def recompute(self, id: uuid.UUID, data: QuotaRecomputeIn) -> QuotaRecomputeOut:
        """Count the quota's active bookings again with today's calendars (M2 spec §6.2) and, per group, today's
        members (M8 spec §14.9), on the days their type counts: those of `subject` (all if None) that end after `from`,
        replacing their rows dated `from` or later (all if None). The answer counts the subject's bookings, or for a
        group those it may be in, so naming one the user may not see on those days is 403 (M3 spec §4.5)."""

        def whom(s: OSSession, quota: Quota) -> Counted:
            ids = map(uuid.UUID, quota.counted_type_ids)
            return counted_people.of_bookings(
                s, quota.workspace_id, ids, ending_after=self._first_moment(s, quota, data)
            )

        asked = self._asked(id, whom, op="run", body=data)
        with self._ctx.write() as s:
            asked.bring(s)
            quota = self._writable(s, id, op="run", body=data, part_of_quota=False)
            subject: str | None = None
            if data.subject is not None:
                subject, issues = _subject(s, quota, data.subject, ("subject",))
                raise_issues(issues)
                self._require_subject(s, quota, subject, lambda days: days.count((data.from_, None)))
            ids = counted_bookings(quota, zone(get_or_404(s, Workspace, quota.workspace_id).time_zone))
            if (first := self._first_moment(s, quota, data)) is not None:
                ids = ids.where(Booking.end_at > first)
            if subject is not None and quota.per == "resource":
                holding = select(BookingResource.booking_id).where(BookingResource.resource_id == uuid.UUID(subject))
                ids = ids.where(Booking.id.in_(holding))
            elif subject is not None and quota.per == "user":
                ids = ids.where(Booking.booked_for == subject)
            subjects = None if subject is None else [subject]
            counted = recount(self._ctx, s, quota, ids, subjects=subjects, since=data.from_)
            s.flush()
            return QuotaRecomputeOut(bookings=counted)

    @staticmethod
    def _first_moment(s: OSSession, quota: Quota, data: QuotaRecomputeIn) -> datetime | None:
        """When `from` begins in the workspace's zone."""
        if data.from_ is None:
            return None
        return at(data.from_, 0, zone(get_or_404(s, Workspace, quota.workspace_id).time_zone))

    def _asked(
        self,
        id: uuid.UUID,
        whom: Callable[[OSSession, Quota], Counted],
        *,
        op: WriteOp,
        body: object,
        counting: Sequence[uuid.UUID] | None = None,
    ) -> AskedGroups:
        """The groups of `whom`, for a write that counts bookings anew in a quota per group; of nobody for another
        quota. Who may not write it is refused first (403) and doesn't set the host to work. `counting`: the types a
        copy counts."""

        def people(s: OSSession) -> Counted:
            quota = s.get(Quota, id)
            if quota is None or quota.per != "group" or s.get(Workspace, quota.workspace_id) is None:
                return Counted()
            counted = None if counting is None else types_out(s, counting)
            source = () if counting is None else types_out(s, quota.booking_type_ids)
            target = self._quota_write(
                s, quota, op=op, body=body, part_of_quota=False, part=None, counted=counted, source_counted=source
            )
            self._ctx.authorize("quota.write", target)  # M10 spec §3.1
            return whom(s, quota)

        return AskedGroups(self._ctx, people)

    def carry_over(self, id: uuid.UUID, data: CarryOverRunIn) -> CarryOverOut:
        """Carry one period of the quota over now: every subject's grant out of the period that
        contains `data.period` (default: the one before the current period) is made, or set right whether or not it
        has expired. `quota.write`. 409 `quota.no_carry_over` for a quota that doesn't carry over; 422
        `period_not_ended` for a period that hasn't ended in the workspace's zone. Without `workspace.view_private`,
        the answer has no counts when the period's numbers tell about private bookings (M3 spec §4.5): who had
        something left depends on them."""
        from .carry_over import carry_period, note_locale, previous_period  # it imports this module

        with self._ctx.read() as s:
            quota = get_or_404(s, Quota, id)
            workspace = get_or_404(s, Workspace, quota.workspace_id)
            target = self._quota_write(s, quota, op="run", body=data, part_of_quota=False, part=None)
            self._ctx.authorize("quota.write", target)  # M10 spec §3.1
            if quota.carry_over is None or quota.period == QuotaPeriod.NONE.value or quota.prototype:
                # A prototype quota counts nothing (M10 spec §3.6), so it has nothing to carry.
                raise InvalidState(f"quota {id} doesn't carry over", code="quota.no_carry_over")
            today = local_date(self._ctx.now(), zone(workspace.time_zone))
            if data.period is None:
                period = previous_period(quota, today)
            else:
                period = period_of(data.period, QuotaPeriod(quota.period), quota.year_start_month)
            assert period is not None  # the period isn't `none`
            if period[1] >= today:
                raise_issues([Issue("value.invalid", ("period",), {"reason": "period_not_ended"})])
            tells = Visibility(self._ctx, s).private_days(quota_out(quota)).period(period)
            counted = not tells or self._ctx.allowed("workspace.view_private", workspace_out(workspace))
        locale = note_locale(self._ctx.hooks, self._ctx.tenant_id, self._ctx.locale)
        done = carry_period(self._ctx, quota.id, period, rerun=True, force=data.force, locale=locale)
        return done if counted else CarryOverOut(created=None, updated=None, unchanged=None)

    def balances(
        self,
        id: uuid.UUID,
        *,
        day: date | None = None,
        subjects: Sequence[str] | None = None,
        limit: int = 100,
        cursor: str | None = None,
    ) -> Page[BalanceOut]:
        """Balances for the period that contains `day` (default: today in the workspace's zone), one per subject:
        `subjects`, or else every resource of the workspace's tree (`per: resource`), every user with usage, grants
        or allowances (`per: user`), every group the quota covers, named (`per: group`), or the one balance (`per:
        workspace`). Sorted by subject (M2 spec §6.5)."""
        check_limit(limit)
        if day is not None and not EARLIEST_DATE <= day <= LATEST_DATE:
            raise_issues([Issue("value.invalid", ("date",), {"reason": "out_of_range"})])
        after = decode_text_cursor(cursor)
        with self._ctx.read() as s:
            quota = self._readable(s, id)
            if quota.prototype:  # it counts nothing (M10 spec §3.6)
                return Page[BalanceOut](items=[], next_cursor=None)
            workspace = get_or_404(s, Workspace, quota.workspace_id)
            if day is None:
                day = local_date(self._ctx.now(), zone(workspace.time_zone))
            visibility = Visibility(self._ctx, s)
            shown = quota_out(quota)
            private = partial(visibility.private_days(shown).period, period_days(quota, day))
            if subjects is not None:
                issues: list[Issue] = []
                names: set[str] = set()
                for position, subject in enumerate(subjects):
                    name, problems = _subject(s, quota, subject, ("subject", position))
                    issues.extend(problems)
                    names.add(name)
                raise_issues(issues)
                for name in sorted(names):
                    visibility.require_quota_subject(shown, name, private)
            else:
                names = every_subject(s, quota)
            ordered = sorted(name for name in names if after is None or name > after)
            page, more = _first_shown(visibility, shown, ordered, limit, private)
            items = subject_balances(s, quota, day, page, now=self._ctx.now())
            if quota.per == "group":
                found = {group.id: group.name for group in name_groups(self._ctx.hooks, self._ctx.tenant_id, page)}
                items = [
                    item.model_copy(update={"subject_name": found.get(item.subject, item.subject)}) for item in items
                ]
            return Page[BalanceOut](items=items, next_cursor=encode_text_cursor(page[-1]) if more else None)

    # `list` comes last: as a class attribute it would shadow the builtin in the signatures above.
    def list(
        self, workspace_id: uuid.UUID, *, external_id: str | None = None, limit: int = 100, cursor: str | None = None
    ) -> Page[QuotaOut]:
        check_filters(external_id=external_id)
        with self._ctx.read() as s:
            workspace = get_or_404(s, Workspace, workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            base = select(Quota).where(Quota.workspace_id == workspace_id)
            if external_id is not None:
                base = base.where(Quota.external_id == external_id)
            return paginate(s, base, Quota, limit=limit, cursor=cursor, convert=quota_out)


def types_out(s: OSSession, ids: Sequence[object]) -> tuple[BookingTypeOut, ...]:
    """The booking types of `ids` that exist, in the order given (M10 spec §3.1's `counted`)."""
    wanted: list[uuid.UUID] = []
    for id in ids:
        try:
            wanted.append(id if isinstance(id, uuid.UUID) else uuid.UUID(str(id)))
        except ValueError:
            continue  # not an id: nothing it names exists
    if not wanted:
        return ()
    found = {t.id: t for t in s.scalars(select(BookingType).where(BookingType.id.in_(set(wanted))))}
    return tuple(booking_type_out(found[id]) for id in dict.fromkeys(wanted) if id in found)


def every_subject(s: OSSession, quota: Quota) -> set[str]:
    match quota.per:
        case "resource":
            nodes = select(WorkspaceNode.resource_id).where(
                WorkspaceNode.workspace_id == quota.workspace_id, WorkspaceNode.resource_id.is_not(None)
            )
            return {str(id) for id in s.scalars(nodes)}
        case "user":
            found: set[str] = set()
            for model in (QuotaUsage, QuotaGrant, QuotaAllowance):
                found.update(s.scalars(select(model.subject).where(model.quota_id == quota.id).distinct()))
            return found
        case "group":
            return set(quota.group_ids)
        case _:
            return {""}


def remove_group(ctx: Context, s: OSSession, group_id: str) -> None:
    """Take a group the host deleted out of every quota per group of the tenant (M8 spec §14.9), with its usage, its
    grants and its allowances, those of a quota it was taken out of before too; each quota it was in gets its
    `quota.updated`. One left without groups stays, and limits nobody. Under the quotas' locks, taken in id order."""
    per_group = select(Quota).where(Quota.per == "group")
    holding = {quota.id for quota in s.scalars(per_group) if group_id in quota.group_ids}
    for model in (QuotaGrant, QuotaAllowance):
        rows = select(model.quota_id).join(Quota, Quota.id == model.quota_id)
        holding.update(s.scalars(rows.where(Quota.per == "group", model.subject == group_id)))
    if not holding:
        return
    ctx.db.lock_quotas(s, sorted(holding))
    locked = per_group.where(Quota.id.in_(holding)).order_by(Quota.id).execution_options(populate_existing=True)
    for quota in s.scalars(locked).all():
        for model in (QuotaUsage, QuotaGrant, QuotaAllowance):
            theirs = delete(model).where(model.quota_id == quota.id, model.subject == group_id)
            s.execute(theirs.execution_options(**_NO_SYNC))
        if group_id in quota.group_ids:
            before = quota_out(quota)
            quota.group_ids = [id for id in quota.group_ids if id != group_id]
            s.flush()
            events.updated(s, "quota", before, quota_out(quota), workspace_id=quota.workspace_id)


class QuotaGrants(_QuotaAccess):
    def get(self, id: uuid.UUID) -> QuotaGrantOut:
        with self._ctx.read() as s:
            grant = get_or_404(s, QuotaGrant, id)
            self._require_grant(s, self._readable(s, grant.quota_id), grant.subject, grant_days(grant))
            return quota_grant_out(grant)

    def create(self, quota_id: uuid.UUID, data: QuotaGrantIn) -> QuotaGrantOut:
        with self._ctx.write() as s:
            quota = self._writable(s, quota_id, op="create", body=data, part_of_quota=True)
            subject, issues = _subject(s, quota, data.subject, ("subject",))
            raise_issues(issues)
            self._require_grant(s, quota, subject, GrantDays(None, data.valid_from, data.valid_until))
            raise_issues(_range_issues(data.valid_from, data.valid_until))
            ensure_external_id_free(s, QuotaGrant, data.external_id)
            grant = QuotaGrant(
                quota_id=quota.id,
                subject=subject,
                amount=data.amount,
                valid_from=data.valid_from,
                valid_until=data.valid_until,
                note=data.note,
                meta=data.metadata,
                external_id=data.external_id,
            )
            s.add(grant)
            s.flush()
            out = quota_grant_out(grant)
            facts = subject_facts(s, quota, subject, private=private_days(s, quota).grant(grant_days(out)))
            events.created(s, "quota_grant", out, workspace_id=quota.workspace_id, facts=facts)
            return out

    def update(self, id: uuid.UUID, patch: QuotaGrantPatch) -> QuotaGrantOut:
        with self._ctx.write() as s:
            grant = get_or_404(s, QuotaGrant, id)
            part = quota_grant_out(grant)
            quota = self._writable(s, grant.quota_id, op="update", body=patch, part_of_quota=True, part=part)
            s.refresh(grant)
            before = quota_grant_out(grant)
            changes = patch.changes()
            stored = grant_days(before)
            changed = stored._replace(**{name: changes[name] for name in _GRANT_WINDOW if name in changes})
            self._require_grant(s, quota, grant.subject, stored, changed)
            _refuse_carried(quota, grant)
            raise_issues(
                _range_issues(
                    changes.get("valid_from", grant.valid_from), changes.get("valid_until", grant.valid_until)
                )
            )
            if "external_id" in changes:
                ensure_external_id_free(s, QuotaGrant, changes["external_id"], grant.id)
            for name, value in changes.items():
                setattr(grant, _COLUMNS.get(name, name), value)
            s.flush()
            out = quota_grant_out(grant)
            days = private_days(s, quota)
            facts = subject_facts(s, quota, grant.subject, private=days.grant(stored) or days.grant(changed))
            events.updated(s, "quota_grant", before, out, workspace_id=quota.workspace_id, facts=facts)
            return out

    def delete(self, id: uuid.UUID) -> None:
        with self._ctx.write() as s:
            grant = get_or_404(s, QuotaGrant, id)
            part = quota_grant_out(grant)
            quota = self._writable(s, grant.quota_id, op="delete", body=None, part_of_quota=True, part=part)
            self._require_grant(s, quota, grant.subject, grant_days(grant))
            _refuse_carried(quota, grant)
            facts = subject_facts(s, quota, grant.subject, private=private_days(s, quota).grant(grant_days(grant)))
            events.deleted(s, "quota_grant", quota_grant_out(grant), workspace_id=quota.workspace_id, facts=facts)
            s.delete(grant)

    def list(
        self, quota_id: uuid.UUID, *, subject: str | None = None, limit: int = 100, cursor: str | None = None
    ) -> Page[QuotaGrantOut]:
        check_filters(subject=subject)
        with self._ctx.read() as s:
            quota = self._readable(s, quota_id)
            base = select(QuotaGrant).where(QuotaGrant.quota_id == quota.id)
            named, shown = self._shown_rows(s, quota, subject)
            if named is not None:
                base = base.where(QuotaGrant.subject == named)
            return paginate(
                s,
                base,
                QuotaGrant,
                limit=limit,
                cursor=cursor,
                convert=quota_grant_out,
                keep=shown.keep,
                prime=shown.prime,
            )


def _refuse_carried(quota: Quota, grant: QuotaGrant) -> None:
    """409 `grant.carried_over` for a carry-over grant while its quota carries over: the schedule keeps it right.
    Without `carry_over`, it's an ordinary grant."""
    if grant.carried_from is not None and quota.carry_over is not None:
        raise InvalidState(f"grant {grant.id} is a carry-over, kept by the quota", code="grant.carried_over")


def _range_issues(valid_from: date, valid_until: date | None) -> list[Issue]:
    if valid_until is not None and valid_until < valid_from:
        return [Issue("value.invalid", ("valid_until",), {"reason": "before_start"})]
    return []


class QuotaAllowances(_QuotaAccess):
    def _allowance_facts(self, s: OSSession, quota: Quota, subject: str) -> dict[str, Any]:
        return self._facts_of(s, quota, [subject])[subject]

    def _facts_of(self, s: OSSession, quota: Quota, subjects: Sequence[str]) -> dict[str, dict[str, Any]]:
        private = self._tells_from_now(s, quota)(private_days(s, quota))
        return facts_of_subjects(s, quota, subjects, private=private)

    def get(self, id: uuid.UUID) -> QuotaAllowanceOut:
        with self._ctx.read() as s:
            row = get_or_404(s, QuotaAllowance, id)
            self._require_allowance(s, self._readable(s, row.quota_id), row.subject)
            return quota_allowance_out(row)

    def create(self, quota_id: uuid.UUID, data: QuotaAllowanceIn) -> QuotaAllowanceOut:
        return self.create_many(quota_id, [data])[0]

    def create_many(self, quota_id: uuid.UUID, items: Sequence[QuotaAllowanceIn]) -> Sequence[QuotaAllowanceOut]:
        """Create them all in one write, each checked as `create` checks one, with a few queries however many there are.
        The first that can't be made raises, and none is made."""
        if not items:
            return []
        with self._ctx.write() as s:
            quota = self._writable(s, quota_id, op="create", body=items[0], part_of_quota=True, more=items[1:])
            subjects: list[str] = []
            for subject, issues in _subjects(s, quota, [data.subject for data in items], ("subject",)):
                raise_issues(issues)
                subjects.append(subject)
            self._require_subjects(s, quota, subjects, self._tells_from_now(s, quota))
            taken: set[tuple[str, date]] = set()
            for some in in_batches(subjects):
                there = select(QuotaAllowance.subject, QuotaAllowance.valid_from).where(
                    QuotaAllowance.quota_id == quota.id, QuotaAllowance.subject.in_(some)
                )
                taken.update((subject, valid_from) for subject, valid_from in s.execute(there))
            rows: list[QuotaAllowance] = []
            for data, subject in zip(items, subjects, strict=True):
                if (subject, data.valid_from) in taken:
                    raise_issues([_duplicate()])
                taken.add((subject, data.valid_from))
                rows.append(
                    QuotaAllowance(
                        quota_id=quota.id,
                        subject=subject,
                        amount=data.amount,
                        valid_from=data.valid_from,
                        pro_rate=data.pro_rate,
                    )
                )
            s.add_all(rows)
            s.flush()
            facts = self._facts_of(s, quota, subjects)
            outs = [quota_allowance_out(row) for row in rows]
            for subject, out in zip(subjects, outs, strict=True):
                events.created(s, "quota_allowance", out, workspace_id=quota.workspace_id, facts=facts[subject])
            return outs

    def update(self, id: uuid.UUID, patch: QuotaAllowancePatch) -> QuotaAllowanceOut:
        with self._ctx.write() as s:
            row = get_or_404(s, QuotaAllowance, id)
            part = quota_allowance_out(row)
            quota = self._writable(s, row.quota_id, op="update", body=patch, part_of_quota=True, part=part)
            self._require_allowance(s, quota, row.subject)
            s.refresh(row)
            before = quota_allowance_out(row)
            changes = patch.changes()
            if "valid_from" in changes:
                raise_issues(_duplicate_issues(s, row.quota_id, row.subject, changes["valid_from"], row.id))
            for name, value in changes.items():
                setattr(row, name, value)
            s.flush()
            out = quota_allowance_out(row)
            facts = self._allowance_facts(s, quota, row.subject)
            events.updated(s, "quota_allowance", before, out, workspace_id=quota.workspace_id, facts=facts)
            return out

    def delete(self, id: uuid.UUID) -> None:
        with self._ctx.write() as s:
            row = get_or_404(s, QuotaAllowance, id)
            part = quota_allowance_out(row)
            quota = self._writable(s, row.quota_id, op="delete", body=None, part_of_quota=True, part=part)
            self._require_allowance(s, quota, row.subject)
            facts = self._allowance_facts(s, quota, row.subject)
            events.deleted(s, "quota_allowance", quota_allowance_out(row), workspace_id=quota.workspace_id, facts=facts)
            s.delete(row)

    def list(
        self, quota_id: uuid.UUID, *, subject: str | None = None, limit: int = 100, cursor: str | None = None
    ) -> Page[QuotaAllowanceOut]:
        check_filters(subject=subject)
        with self._ctx.read() as s:
            quota = self._readable(s, quota_id)
            base = select(QuotaAllowance).where(QuotaAllowance.quota_id == quota.id)
            named, shown = self._shown_rows(s, quota, subject)
            if named is not None:
                base = base.where(QuotaAllowance.subject == named)
            return paginate(
                s,
                base,
                QuotaAllowance,
                limit=limit,
                cursor=cursor,
                convert=quota_allowance_out,
                keep=shown.keep,
                prime=shown.prime,
            )


def _duplicate_issues(
    s: OSSession, quota_id: uuid.UUID, subject: str, valid_from: date, own_id: uuid.UUID | None = None
) -> list[Issue]:
    """One allowance per subject and `valid_from`."""
    statement = select(QuotaAllowance.id).where(
        QuotaAllowance.quota_id == quota_id, QuotaAllowance.subject == subject, QuotaAllowance.valid_from == valid_from
    )
    if own_id is not None:
        statement = statement.where(QuotaAllowance.id != own_id)
    return [] if s.scalar(statement.limit(1)) is None else [_duplicate()]


def _duplicate() -> Issue:
    return Issue("value.invalid", ("valid_from",), {"reason": "duplicate"})


def subject_facts(s: OSSession, quota: Quota, subject: str, *, private: bool) -> dict[str, Any]:
    """What reading the log needs to hide a grant's or an allowance's event (M3 spec §4.5, §5.3): whether it tells
    about private bookings (`private`) or its quota keeps balances to their own (M8 spec §4.5), the user the subject is,
    and the quota, which may be gone by then."""
    return facts_of_subjects(s, quota, [subject], private=private)[subject]


def facts_of_subjects(
    s: OSSession, quota: Quota, subjects: Sequence[str], *, private: bool
) -> dict[str, dict[str, Any]]:
    """`subject_facts` of each, read together."""
    shown = quota_out(quota).model_dump(mode="json")
    users: dict[str, str] = {}
    for some in in_batches(subjects):
        users |= subject_users(s, quota.per, some)
    return {
        subject: {
            "counts_private": private,
            "balances_own": quota.balances == "own",
            "user_id": users.get(subject),
            "quota": shown,
        }
        for subject in subjects
    }


_NOT_COPIED = frozenset({"id", "tenant_id", "external_id", "prototype", "counted_days", "created_at", "updated_at"})
"""A quota copy's own columns (M10 spec §3.6); it takes every other from the prototype. It counts its type always."""
