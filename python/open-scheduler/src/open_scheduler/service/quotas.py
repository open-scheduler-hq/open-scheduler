"""Quota, grant and allowance operations, balances and recomputing (M2 spec §6). Writes need `workspace.admin` on
the quota's workspace and lock the quota's row; reads need `workspace.view`.

Subjects follow the quota's `per`: a resource id of the tenant (stored in its canonical form), a user id (1–255
characters), or "" for `per: workspace`.
"""

import uuid
from collections.abc import Sequence
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import delete, select

from ..engine import ACTIVE_STATUSES, BookingStatus
from ..engine.fields import Issue
from ..engine.localtime import at, local_date, zone
from ..engine.quotas import balance
from ..schemas import (
    EARLIEST_DATE,
    LATEST_DATE,
    BalanceOut,
    ExpiringOut,
    Page,
    QuotaAllowanceIn,
    QuotaAllowanceOut,
    QuotaAllowancePatch,
    QuotaGrantIn,
    QuotaGrantOut,
    QuotaGrantPatch,
    QuotaIn,
    QuotaOut,
    QuotaPatch,
    QuotaRecomputeIn,
    QuotaRecomputeOut,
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
from . import access, events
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
from .convert import quota_allowance_out, quota_grant_out, quota_out, workspace_out
from .quota_usage import allowance_specs, grant_specs, quota_spec, recount
from .visibility import Visibility, subject_users

__all__ = ["QuotaAllowances", "QuotaGrants", "Quotas"]

_COLUMNS = {"metadata": "meta"}
_FIXED = ("unit", "per")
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


def _subject(s: OSSession, quota: Quota, subject: str, path: tuple[str | int, ...]) -> tuple[str, list[Issue]]:
    """`subject` in its stored form, and what's wrong with it for this quota."""
    if "\x00" in subject:  # query parameters reach here unchecked; PostgreSQL text can't hold NUL
        return subject, [Issue("value.invalid", path, {"reason": "nul_character"})]
    match quota.per:
        case "resource":
            try:
                id = uuid.UUID(subject)
            except ValueError:
                return subject, [Issue("reference.not_found", path)]
            if s.get(Resource, id) is None:
                return subject, [Issue("reference.not_found", path)]
            return str(id), []
        case "user":
            return subject, [] if subject else [Issue("value.invalid", path, {"reason": "subject"})]
        case _:
            return subject, [Issue("value.invalid", path, {"reason": "subject"})] if subject else []


def _filter_subject(quota: Quota, subject: str) -> str:
    """A subject to filter by: resource ids in their stored form, anything else as given."""
    if quota.per == "resource":
        try:
            return str(uuid.UUID(subject))
        except ValueError:
            return subject
    return subject


def _type_uuids(quota: Quota) -> list[uuid.UUID]:
    return [uuid.UUID(id) for id in quota.booking_type_ids]


def _first_shown(visibility: Visibility, quota: QuotaOut, ordered: Sequence[str], limit: int) -> tuple[list[str], bool]:
    """The first `limit` of `ordered` whose numbers the user may see (M3 spec §4.5), and whether more follow. Subjects
    are asked about a page at a time, so a page is still full when some are left out."""
    if not visibility.hides_quota_subjects(quota):
        return list(ordered[:limit]), len(ordered) > limit
    shown: list[str] = []
    for start in range(0, len(ordered), limit + 1):
        chunk = ordered[start : start + limit + 1]
        allowed = visibility.quota_subjects(quota, chunk)
        shown.extend(subject for subject in chunk if subject in allowed)
        if len(shown) > limit:
            break
    return shown[:limit], len(shown) > limit


class _ShownSubjects:
    """Which grants or allowances of a list the user may see (M3 spec §4.5): each batch's subjects are asked at
    once."""

    def __init__(self, visibility: Visibility, quota: QuotaOut) -> None:
        self._visibility = visibility
        self._quota = quota
        self._allowed: set[str] = set()

    def prime(self, rows: Sequence[QuotaGrant] | Sequence[QuotaAllowance]) -> None:
        self._allowed |= self._visibility.quota_subjects(self._quota, [row.subject for row in rows])

    def keep(self, item: QuotaGrantOut | QuotaAllowanceOut) -> bool:
        return item.subject in self._allowed


class _QuotaAccess:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def _readable(self, s: OSSession, quota_id: uuid.UUID) -> Quota:
        quota = get_or_404(s, Quota, quota_id)
        workspace = get_or_404(s, Workspace, quota.workspace_id)
        self._ctx.authorize("workspace.view", workspace_out(workspace))
        return quota

    def _writable(self, s: OSSession, quota_id: uuid.UUID) -> Quota:
        """The quota, authorized for `workspace.admin`, locked and read again."""
        quota = get_or_404(s, Quota, quota_id)
        workspace = get_or_404(s, Workspace, quota.workspace_id)
        self._ctx.authorize("workspace.admin", workspace_out(workspace))
        self._ctx.db.lock_quotas(s, [quota.id])
        s.refresh(quota)
        return quota

    def _require_subject(self, s: OSSession, quota: Quota, subject: str) -> None:
        """403 unless the user may see the subject's numbers of the quota (M3 spec §4.5): reading a grant or an
        allowance, and writing one, since nobody changes what they can't see (§4.2)."""
        Visibility(self._ctx, s).require_quota_subject(quota_out(quota), subject)

    def _shown_subjects(
        self, s: OSSession, quota: Quota, subject: str | None
    ) -> tuple[str | None, _ShownSubjects | None]:
        """A list's `subject` filter in its stored form, which the user must be allowed to see (403, M3 spec §4.5);
        without one, what keeps the rows of the subjects they may see."""
        if subject is not None:
            stored = _filter_subject(quota, subject)
            self._require_subject(s, quota, stored)
            return stored, None
        return None, _ShownSubjects(Visibility(self._ctx, s), quota_out(quota))


class Quotas(_QuotaAccess):
    def get(self, id: uuid.UUID) -> QuotaOut:
        with self._ctx.read() as s:
            return quota_out(self._readable(s, id))

    def create(self, data: QuotaIn) -> QuotaOut:
        """A new quota counts the active bookings of its types that already exist."""
        with self._ctx.write() as s:
            issues: list[Issue] = []
            workspace = lookup(s, Workspace, data.workspace_id, ("workspace_id",), issues)
            raise_issues(issues)
            assert workspace is not None
            self._ctx.authorize("workspace.admin", workspace_out(workspace))
            raise_issues(_type_issues(s, workspace.id, data.booking_type_ids))
            ensure_external_id_free(s, Quota, data.external_id)
            quota = Quota(
                workspace_id=workspace.id,
                name=data.name,
                booking_type_ids=[str(id) for id in data.booking_type_ids],
                unit=data.unit,
                per=data.per,
                period=data.period,
                year_start_month=data.year_start_month,
                allowance=data.allowance,
                on_exceed=data.on_exceed,
                description=data.description,
                meta=data.metadata,
                external_id=data.external_id,
            )
            s.add(quota)
            s.flush()
            ids = select(Booking.id).where(
                Booking.workspace_id == workspace.id, Booking.booking_type_id.in_(data.booking_type_ids)
            )
            recount(s, quota, ids)
            s.flush()
            out = quota_out(quota)
            events.created(s, "quota", out, workspace_id=quota.workspace_id)
            return out

    def update(self, id: uuid.UUID, patch: QuotaPatch) -> QuotaOut:
        """A change of `booking_type_ids` drops the usage of the types that left and counts the active bookings of the
        types that joined, with today's calendars. Nothing is checked again (M2 spec §6.4)."""
        with self._ctx.write() as s:
            quota = self._writable(s, id)
            before_out = quota_out(quota)
            changes = patch.changes()
            if "booking_type_ids" in changes:
                counted = [uuid.UUID(t) for t in quota.booking_type_ids]
                if Visibility(self._ctx, s).publishes_quota(counted, changes["booking_type_ids"]):
                    # Taking the last private type out shows every subject's numbers (M3 spec §4.5, §4.8).
                    workspace = get_or_404(s, Workspace, quota.workspace_id)
                    self._ctx.authorize("workspace.view_private", workspace_out(workspace))
            issues = [
                Issue("value.invalid", (name,), {"reason": "fixed"})
                for name in _FIXED
                if name in changes and changes[name] != getattr(quota, name)
            ]
            if "booking_type_ids" in changes:
                issues.extend(_type_issues(s, quota.workspace_id, changes["booking_type_ids"]))
            raise_issues(issues)
            if "external_id" in changes:
                ensure_external_id_free(s, Quota, changes["external_id"], quota.id)
            before = set(quota.booking_type_ids)
            for name, value in changes.items():
                if name in _FIXED:
                    continue
                if name == "booking_type_ids":
                    value = [str(item) for item in value]
                setattr(quota, _COLUMNS.get(name, name), value)
            s.flush()
            if "booking_type_ids" in changes:
                after = set(quota.booking_type_ids)
                if left := before - after:
                    of_left = select(Booking.id).where(Booking.booking_type_id.in_([uuid.UUID(t) for t in left]))
                    s.execute(
                        delete(QuotaUsage)
                        .where(QuotaUsage.quota_id == quota.id, QuotaUsage.booking_id.in_(of_left))
                        .execution_options(**_NO_SYNC)
                    )
                if joined := after - before:
                    recount(
                        s,
                        quota,
                        select(Booking.id).where(
                            Booking.workspace_id == quota.workspace_id,
                            Booking.booking_type_id.in_([uuid.UUID(t) for t in joined]),
                        ),
                    )
                s.flush()
            out = quota_out(quota)
            events.updated(s, "quota", before_out, out, workspace_id=quota.workspace_id)
            return out

    def delete(self, id: uuid.UUID) -> None:
        """Deleting a quota deletes its grants, allowances and usage."""
        with self._ctx.write() as s:
            quota = self._writable(s, id)
            # Its grants, allowances and usage go with it: only its own event (M3 spec §5.2).
            events.deleted(s, "quota", quota_out(quota), workspace_id=quota.workspace_id)
            for model in (QuotaUsage, QuotaGrant, QuotaAllowance):
                s.execute(delete(model).where(model.quota_id == quota.id).execution_options(**_NO_SYNC))
            s.delete(quota)

    def recompute(self, id: uuid.UUID, data: QuotaRecomputeIn) -> QuotaRecomputeOut:
        """Count the quota's active bookings again with today's calendars (M2 spec §6.2): those of `subject` (all if
        None) that end after `from`, replacing their rows dated `from` or later (all if None). The answer counts the
        subject's bookings, so naming one the user may not see is 403 (M3 spec §4.5)."""
        with self._ctx.write() as s:
            quota = self._writable(s, id)
            subject: str | None = None
            if data.subject is not None:
                subject, issues = _subject(s, quota, data.subject, ("subject",))
                raise_issues(issues)
                self._require_subject(s, quota, subject)
            workspace = get_or_404(s, Workspace, quota.workspace_id)
            ids = select(Booking.id).where(
                Booking.workspace_id == quota.workspace_id, Booking.booking_type_id.in_(_type_uuids(quota))
            )
            if data.from_ is not None:
                ids = ids.where(Booking.end_at > at(data.from_, 0, zone(workspace.time_zone)))
            if subject is not None and quota.per == "resource":
                holding = select(BookingResource.booking_id).where(BookingResource.resource_id == uuid.UUID(subject))
                ids = ids.where(Booking.id.in_(holding))
            elif subject is not None and quota.per == "user":
                ids = ids.where(Booking.booked_for == subject)
            counted = recount(s, quota, ids, subject=subject, since=data.from_)
            s.flush()
            return QuotaRecomputeOut(bookings=counted)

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
        or allowances (`per: user`), or the one balance (`per: workspace`). Sorted by subject (M2 spec §6.5)."""
        check_limit(limit)
        if day is not None and not EARLIEST_DATE <= day <= LATEST_DATE:
            raise_issues([Issue("value.invalid", ("date",), {"reason": "out_of_range"})])
        after = decode_text_cursor(cursor)
        with self._ctx.read() as s:
            quota = self._readable(s, id)
            workspace = get_or_404(s, Workspace, quota.workspace_id)
            if day is None:
                day = local_date(self._ctx.now(), zone(workspace.time_zone))
            visibility = Visibility(self._ctx, s)
            shown = quota_out(quota)
            if subjects is not None:
                issues: list[Issue] = []
                names: set[str] = set()
                for position, subject in enumerate(subjects):
                    name, problems = _subject(s, quota, subject, ("subject", position))
                    issues.extend(problems)
                    names.add(name)
                raise_issues(issues)
                for name in sorted(names):
                    visibility.require_quota_subject(shown, name)
            else:
                names = _every_subject(s, quota)
            ordered = sorted(name for name in names if after is None or name > after)
            page, more = _first_shown(visibility, shown, ordered, limit)
            items = _balances(s, quota, day, page)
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


def _every_subject(s: OSSession, quota: Quota) -> set[str]:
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
        case _:
            return {""}


def _balances(s: OSSession, quota: Quota, day: date, subjects: Sequence[str]) -> list[BalanceOut]:
    if not subjects:
        return []
    spec = quota_spec(quota)
    active = [status.value for status in ACTIVE_STATUSES]
    booked: dict[str, dict[date, Decimal]] = {subject: {} for subject in subjects}
    requested: dict[str, dict[date, Decimal]] = {subject: {} for subject in subjects}
    rows = s.execute(
        select(QuotaUsage.subject, QuotaUsage.date, QuotaUsage.amount, Booking.status)
        .join(Booking, Booking.id == QuotaUsage.booking_id)
        .where(QuotaUsage.quota_id == quota.id, QuotaUsage.subject.in_(subjects), Booking.status.in_(active))
    )
    for subject, when, amount, status in rows:
        for totals in (booked, requested) if status == BookingStatus.REQUESTED.value else (booked,):
            totals[subject][when] = totals[subject].get(when, Decimal(0)) + amount
    grants = grant_specs(s, quota.id, subjects)
    allowances = allowance_specs(s, quota.id, subjects)
    found: list[BalanceOut] = []
    for subject in subjects:
        result = balance(spec, day, booked[subject], requested[subject], allowances[subject], grants[subject])
        found.append(
            BalanceOut(
                subject=subject,
                period_start=None if result.period is None else result.period[0],
                period_end=None if result.period is None else result.period[1],
                allowance=result.allowance,
                granted=result.granted,
                deducted=result.deducted,
                used=result.used,
                requested=result.requested,
                remaining=result.remaining,
                expiring=[ExpiringOut(amount=amount, on=on) for amount, on in result.expiring],
            )
        )
    return found


class QuotaGrants(_QuotaAccess):
    def get(self, id: uuid.UUID) -> QuotaGrantOut:
        with self._ctx.read() as s:
            grant = get_or_404(s, QuotaGrant, id)
            self._require_subject(s, self._readable(s, grant.quota_id), grant.subject)
            return quota_grant_out(grant)

    def create(self, quota_id: uuid.UUID, data: QuotaGrantIn) -> QuotaGrantOut:
        with self._ctx.write() as s:
            quota = self._writable(s, quota_id)
            subject, issues = _subject(s, quota, data.subject, ("subject",))
            raise_issues(issues)
            self._require_subject(s, quota, subject)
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
            events.created(
                s, "quota_grant", out, workspace_id=quota.workspace_id, facts=_subject_facts(s, quota, subject)
            )
            return out

    def update(self, id: uuid.UUID, patch: QuotaGrantPatch) -> QuotaGrantOut:
        with self._ctx.write() as s:
            grant = get_or_404(s, QuotaGrant, id)
            quota = self._writable(s, grant.quota_id)
            self._require_subject(s, quota, grant.subject)
            s.refresh(grant)
            before = quota_grant_out(grant)
            changes = patch.changes()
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
            facts = _subject_facts(s, quota, grant.subject)
            events.updated(s, "quota_grant", before, out, workspace_id=quota.workspace_id, facts=facts)
            return out

    def delete(self, id: uuid.UUID) -> None:
        with self._ctx.write() as s:
            grant = get_or_404(s, QuotaGrant, id)
            quota = self._writable(s, grant.quota_id)
            self._require_subject(s, quota, grant.subject)
            facts = _subject_facts(s, quota, grant.subject)
            events.deleted(s, "quota_grant", quota_grant_out(grant), workspace_id=quota.workspace_id, facts=facts)
            s.delete(grant)

    def list(
        self, quota_id: uuid.UUID, *, subject: str | None = None, limit: int = 100, cursor: str | None = None
    ) -> Page[QuotaGrantOut]:
        check_filters(subject=subject)
        with self._ctx.read() as s:
            quota = self._readable(s, quota_id)
            base = select(QuotaGrant).where(QuotaGrant.quota_id == quota.id)
            named, shown = self._shown_subjects(s, quota, subject)
            if named is not None:
                base = base.where(QuotaGrant.subject == named)
            return paginate(
                s,
                base,
                QuotaGrant,
                limit=limit,
                cursor=cursor,
                convert=quota_grant_out,
                keep=None if shown is None else shown.keep,
                prime=None if shown is None else shown.prime,
            )


def _range_issues(valid_from: date, valid_until: date | None) -> list[Issue]:
    if valid_until is not None and valid_until < valid_from:
        return [Issue("value.invalid", ("valid_until",), {"reason": "before_start"})]
    return []


class QuotaAllowances(_QuotaAccess):
    def get(self, id: uuid.UUID) -> QuotaAllowanceOut:
        with self._ctx.read() as s:
            row = get_or_404(s, QuotaAllowance, id)
            self._require_subject(s, self._readable(s, row.quota_id), row.subject)
            return quota_allowance_out(row)

    def create(self, quota_id: uuid.UUID, data: QuotaAllowanceIn) -> QuotaAllowanceOut:
        with self._ctx.write() as s:
            quota = self._writable(s, quota_id)
            subject, issues = _subject(s, quota, data.subject, ("subject",))
            raise_issues(issues)
            self._require_subject(s, quota, subject)
            raise_issues(_duplicate_issues(s, quota.id, subject, data.valid_from))
            row = QuotaAllowance(quota_id=quota.id, subject=subject, amount=data.amount, valid_from=data.valid_from)
            s.add(row)
            s.flush()
            out = quota_allowance_out(row)
            facts = _subject_facts(s, quota, subject)
            events.created(s, "quota_allowance", out, workspace_id=quota.workspace_id, facts=facts)
            return out

    def update(self, id: uuid.UUID, patch: QuotaAllowancePatch) -> QuotaAllowanceOut:
        with self._ctx.write() as s:
            row = get_or_404(s, QuotaAllowance, id)
            quota = self._writable(s, row.quota_id)
            self._require_subject(s, quota, row.subject)
            s.refresh(row)
            before = quota_allowance_out(row)
            changes = patch.changes()
            if "valid_from" in changes:
                raise_issues(_duplicate_issues(s, row.quota_id, row.subject, changes["valid_from"], row.id))
            for name, value in changes.items():
                setattr(row, name, value)
            s.flush()
            out = quota_allowance_out(row)
            facts = _subject_facts(s, quota, row.subject)
            events.updated(s, "quota_allowance", before, out, workspace_id=quota.workspace_id, facts=facts)
            return out

    def delete(self, id: uuid.UUID) -> None:
        with self._ctx.write() as s:
            row = get_or_404(s, QuotaAllowance, id)
            quota = self._writable(s, row.quota_id)
            self._require_subject(s, quota, row.subject)
            facts = _subject_facts(s, quota, row.subject)
            events.deleted(s, "quota_allowance", quota_allowance_out(row), workspace_id=quota.workspace_id, facts=facts)
            s.delete(row)

    def list(
        self, quota_id: uuid.UUID, *, subject: str | None = None, limit: int = 100, cursor: str | None = None
    ) -> Page[QuotaAllowanceOut]:
        check_filters(subject=subject)
        with self._ctx.read() as s:
            quota = self._readable(s, quota_id)
            base = select(QuotaAllowance).where(QuotaAllowance.quota_id == quota.id)
            named, shown = self._shown_subjects(s, quota, subject)
            if named is not None:
                base = base.where(QuotaAllowance.subject == named)
            return paginate(
                s,
                base,
                QuotaAllowance,
                limit=limit,
                cursor=cursor,
                convert=quota_allowance_out,
                keep=None if shown is None else shown.keep,
                prime=None if shown is None else shown.prime,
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
    if s.scalar(statement.limit(1)) is None:
        return []
    return [Issue("value.invalid", ("valid_from",), {"reason": "duplicate"})]


def _subject_facts(s: OSSession, quota: Quota, subject: str) -> dict[str, Any]:
    """What reading the log needs to hide a grant's or an allowance's event (M3 spec §4.5, §5.3): whether the quota
    counts a private type, the user the subject is, and the quota, which may be gone by then."""
    counted = [uuid.UUID(t) for t in quota.booking_type_ids]
    private = access.private_types(s, counted)
    return {
        "counts_private": any(private.get(t, False) for t in counted),
        "user_id": subject_users(s, quota.per, [subject]).get(subject),
        "quota": quota_out(quota).model_dump(mode="json"),
    }
