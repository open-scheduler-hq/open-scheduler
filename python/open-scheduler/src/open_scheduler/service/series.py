"""Series of bookings (M2 spec §7): a template and a rule, expanded into ordinary bookings, its occurrences.

Creating a series runs in one transaction: look up the type and resources → read the rule and expand it from the
template's times in the series' zone → authorize each occurrence as a new booking → lock the type's quotas, then the
resources → the template's business rules → each occurrence's check, in date order, each saved before the next is
checked, so it counts for them. A rejected occurrence gets the problem a single booking would have got; with `fail`
one of them saves nothing, with `skip` they're left out and excluded.
"""

import uuid
from dataclasses import replace
from datetime import datetime

from sqlalchemy import select

from ..engine import BookingStatus
from ..engine.fields import Issue, visible_values
from ..engine.localtime import zone
from ..engine.recurrence import (
    MAX_OCCURRENCES,
    MAX_SPAN_YEARS,
    Occurrence,
    RecurrenceRule,
    RuleError,
    SeriesEmpty,
    SeriesTooLong,
    expand,
    parse_rule,
)
from ..engine.statuses import Approval, approve_needed, initial_status
from ..errors import Conflict, SeriesRejected, ValidationFailed
from ..ids import uuid7
from ..schemas import (
    BookingWrite,
    OccurrenceIssue,
    OccurrenceProblem,
    Page,
    RejectedOccurrence,
    SeriesIn,
    SeriesOut,
    SeriesWrite,
    to_json_value,
)
from ..storage.models import BookingSeries, BookingSeriesResource, BookingType, Quota, Resource, Workspace
from ..storage.tenant import OSSession
from . import booking_steps as steps
from .context import (
    Context,
    calendar_range_issues,
    check_filters,
    ensure_external_id_free,
    field_defs,
    get_or_404,
    lookup,
    paginate,
    raise_issues,
)
from .convert import series_out, workspace_out
from .quota_usage import lock_booking_quotas

__all__ = ["Series"]


class Series:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    # --- reading ------------------------------------------------------------------------------------------------

    def get(self, id: uuid.UUID) -> SeriesOut:
        with self._ctx.read() as s:
            series = get_or_404(s, BookingSeries, id)
            workspace = get_or_404(s, Workspace, series.workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            return series_out(series)

    # --- writing ------------------------------------------------------------------------------------------------

    def create(self, data: SeriesIn) -> SeriesWrite:
        """Expand the rule and save each occurrence that passes its check (M2 spec §7.3). Raises `SeriesRejected`
        (409, nothing saved) when an occurrence is rejected with `fail`, or every one with `skip`."""
        with self._ctx.write() as s:
            issues: list[Issue] = []
            booking_type = lookup(s, BookingType, data.booking_type_id, ("booking_type_id",), issues)
            resources = steps.lookup_resources(s, data.resources, issues)
            raise_issues(issues)
            assert booking_type is not None
            workspace = get_or_404(s, Workspace, booking_type.workspace_id)
            time_zone = data.time_zone or workspace.time_zone
            rule, occurrences = _expand(data, time_zone)
            default = initial_status(Approval(booking_type.approval))
            template = steps.Plan(
                booking_type=booking_type,
                defs=field_defs(booking_type.field_defs),
                start=occurrences[0].start,
                end=occurrences[0].end,
                allocations=steps.resolve(data.resources, booking_type),
                fields=data.fields,
                check_fields=True,
                description=data.description,
                metadata=data.metadata,
                external_id=None,  # the series has `data.external_id`; its occurrences have none
                status=BookingStatus(data.status) if data.status is not None else default,
                created_by=self._ctx.user.id,
            )
            plans = [replace(template, start=o.start, end=o.end) for o in occurrences]
            for plan in plans:
                draft = plan.draft()
                self._ctx.authorize("booking.create", draft)
                if approve_needed(default, plan.status):
                    self._ctx.authorize("booking.approve", draft)
            quotas = lock_booking_quotas(self._ctx.db, s, workspace.id, [booking_type.id])
            self._ctx.db.lock_resources(s, list(resources))
            raise_issues(steps.business_issues(s, workspace.id, template, resources))
            ensure_external_id_free(s, BookingSeries, data.external_id)
            series = BookingSeries(
                id=uuid7(),
                workspace_id=workspace.id,
                booking_type_id=booking_type.id,
                rule=rule.text,
                time_zone=time_zone,
                start_at=template.start,
                end_at=template.end,
                fields=visible_values(template.defs, template.fields),
                description=data.description,
                meta=data.metadata,
                external_id=data.external_id,
                created_by=template.created_by,
                version=1,
                excluded=[],
                allocations=[BookingSeriesResource(resource_id=r, amount=a) for r, a in template.allocations],
            )
            s.add(series)
            s.flush()
            saved, skipped = self._save(s, series, list(zip(occurrences, plans, strict=True)), resources, quotas)
            if skipped and (data.on_conflict == "fail" or not saved):
                detail = f"{len(skipped)} of the series' {len(occurrences)} occurrences were rejected"
                raise SeriesRejected(detail, skipped)
            _exclude(series, [o.recurrence_id for o in skipped])
            s.flush()
            return SeriesWrite(**series_out(series, template.defs).model_dump(), bookings=saved, skipped=skipped)

    # --- steps --------------------------------------------------------------------------------------------------

    def _save(
        self,
        s: OSSession,
        series: BookingSeries,
        planned: list[tuple[Occurrence, steps.Plan]],
        resources: dict[uuid.UUID, Resource],
        quotas: list[Quota],
    ) -> tuple[list[BookingWrite], list[RejectedOccurrence]]:
        """Check each occurrence in date order and save it if it passes, before the next one is checked."""
        saved: list[BookingWrite] = []
        rejected: list[RejectedOccurrence] = []
        for occurrence, plan in planned:
            booking_id = uuid7()
            try:
                warnings, usage = steps.check(self._ctx, s, booking_id, series.workspace_id, plan, resources, quotas)
            except (ValidationFailed, Conflict) as error:
                rejected.append(_rejected(occurrence, error))
                continue
            booking = steps.insert(
                s, booking_id, plan, usage, series_id=series.id, recurrence_id=occurrence.recurrence_id
            )
            saved.append(steps.answer(booking, plan.defs, warnings, None))
        return saved, rejected

    # `list` comes last: as a class attribute it would shadow the builtin in the signatures above.
    def list(
        self, workspace_id: uuid.UUID, *, external_id: str | None = None, limit: int = 100, cursor: str | None = None
    ) -> Page[SeriesOut]:
        """A workspace's series, oldest first; with `external_id`, only that one."""
        check_filters(external_id=external_id)
        with self._ctx.read() as s:
            workspace = get_or_404(s, Workspace, workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            base = select(BookingSeries).where(BookingSeries.workspace_id == workspace_id)
            if external_id is not None:
                base = base.where(BookingSeries.external_id == external_id)
            types = s.scalars(select(BookingType).where(BookingType.workspace_id == workspace_id))
            defs = {t.id: field_defs(t.field_defs) for t in types}
            return paginate(
                s,
                base,
                BookingSeries,
                limit=limit,
                cursor=cursor,
                convert=lambda x: series_out(x, defs[x.booking_type_id]),
            )


def _expand(data: SeriesIn, time_zone: str) -> tuple[RecurrenceRule, list[Occurrence]]:
    """Read the rule and expand it from the template's times in `time_zone` (M2 spec §7.2). The times are checked
    first: `end` after `start`, both within the years 2 to 9998, as local times need. The rule's problems are 422 at
    `("rule",)`: `series.invalid_rule`, `series.too_long` or `series.empty`."""
    issues = calendar_range_issues(data.start, data.end, ("start", "end"))
    if not issues and data.end <= data.start:
        issues.append(Issue("booking.end_before_start", ("end",)))
    rule: RecurrenceRule | None = None
    try:
        rule = parse_rule(data.rule)
    except RuleError as error:
        issues.append(Issue("series.invalid_rule", ("rule",), {"reason": error.reason, "part": error.part}))
    raise_issues(issues)
    assert rule is not None
    try:
        return rule, expand(rule, data.start, data.end, zone(time_zone))
    except SeriesTooLong as error:
        limits = {"max_occurrences": MAX_OCCURRENCES, "max_years": MAX_SPAN_YEARS}
        raise ValidationFailed([Issue("series.too_long", ("rule",), limits)]) from error
    except SeriesEmpty as error:
        raise ValidationFailed([Issue("series.empty", ("rule",), {"max_years": MAX_SPAN_YEARS})]) from error


def _rejected(occurrence: Occurrence, error: ValidationFailed | Conflict) -> RejectedOccurrence:
    """The occurrence with the problem a single booking at its times would have got (spec §5.6)."""
    errors: list[OccurrenceIssue] | None = None
    conflicts: list[dict[str, object]] | None = None
    if isinstance(error, ValidationFailed):
        errors = [
            OccurrenceIssue(code=i.code, path=list(i.path), params=to_json_value(dict(i.params))) for i in error.issues
        ]
    else:
        conflicts = to_json_value(error.conflicts)
    problem = OccurrenceProblem(
        status=error.status,
        code=error.code,
        detail=error.detail,
        params=to_json_value(error.params),
        errors=errors,
        conflicts=conflicts,
    )
    return RejectedOccurrence(
        recurrence_id=occurrence.recurrence_id, start=occurrence.start, end=occurrence.end, problem=problem
    )


def _exclude(series: BookingSeries, recurrence_ids: list[datetime]) -> None:
    """Add occurrences to `excluded`, which holds their `recurrence_id`s as UTC ISO strings in time order."""
    times = {datetime.fromisoformat(text) for text in series.excluded} | set(recurrence_ids)
    series.excluded = [to_json_value(t) for t in sorted(times)]
