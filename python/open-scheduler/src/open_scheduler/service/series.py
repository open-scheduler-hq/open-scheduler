"""Series of bookings (M2 spec §7): a template and a rule, expanded into ordinary bookings, its occurrences.

Creating a series runs in one transaction: look up the type and resources → read the rule and expand it from the
template's times in the series' zone → authorize each occurrence as a new booking → lock the type's quotas, then the
resources → the template's business rules → each occurrence's check, in date order, each saved before the next is
checked, so it counts for them. A rejected occurrence gets the problem a single booking would have got; with `fail`
one of them saves nothing, with `skip` they're left out and excluded.

Changing a series (§7.4) runs in one transaction too: authorize the write on the template, as the series' first
occurrence (so a series with nothing left to change is still guarded) → look up the body's resources → lock the
series' row and read it again → If-Match → lock the occurrences the write acts on, in id order, and read them again →
authorize each of them → lock quotas, then resources → write. It acts only on occurrences that haven't started: those
whose stored start is after now.
"""

import uuid
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import replace
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select

from ..engine import ACTIVE_STATUSES, BookingStatus
from ..engine.fields import CustomFieldType, FieldDef, Issue, kept_values, visible_values
from ..engine.localtime import local_date, zone
from ..engine.recurrence import (
    MAX_OCCURRENCES,
    MAX_SPAN_YEARS,
    Occurrence,
    RecurrenceRule,
    RuleError,
    SeriesEmpty,
    SeriesTooLong,
    expand,
    expand_local,
    parse_rule,
)
from ..engine.statuses import Approval, StatusAction, approve_needed, initial_status, transition, updated_status
from ..errors import Conflict, NotFound, SeriesRejected, Stale, ValidationFailed
from ..ids import uuid7
from ..schemas import (
    BookingDraft,
    BookingOut,
    BookingWrite,
    OccurrenceIssue,
    OccurrenceProblem,
    Page,
    RejectedOccurrence,
    SeriesAction,
    SeriesConflictMode,
    SeriesIn,
    SeriesOut,
    SeriesPatch,
    SeriesRight,
    SeriesWrite,
    to_json_value,
)
from ..storage.models import Booking, BookingSeries, BookingSeriesResource, BookingType, Quota, Resource, Workspace
from ..storage.tenant import OSSession
from . import access, counted_people, events, stages
from . import booking_steps as steps
from .across import Searched, require_scope, searched
from .across import mine as mine_clause
from .booking_status import (
    DONE,
    PERMISSIONS,
    TARGETS,
    add_excluded,
    current_stage,
    drop_history,
    record_status,
    series_stages,
    stage_step,
)
from .context import (
    Context,
    calendar_range_issues,
    check_filters,
    ensure_external_id_free,
    field_defs,
    get_or_404,
    lookup_shared,
    paginate,
    raise_issues,
)
from .convert import booking_out, series_out, workspace_out
from .event_facts import Facts, facts, of_booking, of_series, pair
from .person_groups import AskedGroups, PersonGroups
from .quota_usage import drop_usage, lock_booking_quotas, write_usage
from .rule_read import SessionRead
from .visibility import Visibility

__all__ = ["Series", "template_draft"]

# A patch with any of these changes the schedule; otherwise it changes the template (M2 spec §7.4).
_SCHEDULE = frozenset({"rule", "start", "end", "time_zone"})


class Series:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    # --- reading ------------------------------------------------------------------------------------------------

    def get(self, id: uuid.UUID, *, include_allowed: bool = False) -> SeriesOut:
        """`workspace.view`, then `booking.view` of the template (403); private fields only with
        `booking.view_private` (M3 spec §4.4). With `include_allowed`, `allowed` lists what the user may do with the
        series, as the timeline's `series_allowed` does, and `view_private` when the user sees its private fields
        (M5 spec §7.1)."""
        self._ctx.prepare_stages()  # whom a substitute stands in for, before the read (decision 20)
        with self._ctx.read() as s:
            series = get_or_404(s, BookingSeries, id)
            workspace = get_or_404(s, Workspace, series.workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            defs = field_defs(series.booking_type.field_defs)
            stage = series_stages(s, [series.id], self._ctx.now())[series.id]
            shown = series_out(series, defs, stage=stage)
            visibility = Visibility(self._ctx, s)
            visibility.require(shown)
            redacted = visibility.redacted(shown, defs)
            if not include_allowed:
                return redacted
            rights: list[SeriesRight] = [
                *series_actions(self._ctx, template_draft(series, self._ctx.plugins.field_types, stage))
            ]
            if any(d.private for d in defs) and visibility.booking_fields(shown, defs):
                rights.append("view_private")
            return redacted.model_copy(update={"allowed": rights})

    # --- writing ------------------------------------------------------------------------------------------------

    def create(self, data: SeriesIn, *, dry_run: bool = False) -> SeriesWrite:
        """Expand the rule and save each occurrence that passes its check (M2 spec §7.3). Raises `SeriesRejected`
        (409, nothing saved) when an occurrence is rejected with `fail`, or every one with `skip`. `dry_run`: every
        check runs and nothing is kept (M5 spec §7.1)."""
        asked = AskedGroups(self._ctx, lambda s: counted_people.of_new_booking(s, data, self._ctx.user.id))
        with self._ctx.write(dry_run=dry_run) as s:
            asked.bring(s)
            issues: list[Issue] = []
            # held while it can't become a prototype (M10 spec §3.6)
            booking_type = lookup_shared(s, BookingType, data.booking_type_id, ("booking_type_id",), issues)
            resources = steps.lookup_resources(s, data.resources, issues)
            raise_issues(issues)
            assert booking_type is not None
            workspace = get_or_404(s, Workspace, booking_type.workspace_id)
            time_zone = data.time_zone or workspace.time_zone
            rule, occurrences = _expand(data, time_zone)
            default = initial_status(Approval(booking_type.approval))
            allocations = steps.resolve(data.resources, booking_type)
            _covering(occurrences, allocations)
            if "booked_for" in data.model_fields_set:
                booked_for = data.booked_for
                steps.guard_guest(self._ctx, s, booked_for)
            else:
                booked_for = access.default_booked_for(s, [r for r, _ in allocations], self._ctx.user.id)
            defs = field_defs(booking_type.field_defs)
            types = self._ctx.plugins.field_types
            fields, field_issues = kept_values(defs, types, {}, data.fields)  # M4 spec §7
            template = steps.Plan(
                booking_type=booking_type,
                defs=defs,
                start=occurrences[0].start,
                end=occurrences[0].end,
                allocations=allocations,
                fields=fields,
                check_fields=True,
                description=data.description,
                metadata=data.metadata,
                external_id=None,  # the series has `data.external_id`; its occurrences have none
                status=BookingStatus(data.status) if data.status is not None else default,
                created_by=self._ctx.user.id,
                booked_for=booked_for,
                types=types,
                override_rules=data.override_rules,
                tentative=data.tentative,
            )
            plans = [replace(template, start=o.start, end=o.end) for o in occurrences]
            visibility = Visibility(self._ctx, s)
            for plan in plans:
                draft = plan.draft()
                self._ctx.authorize("booking.create", draft)
                if approve_needed(default, plan.status):
                    steps.authorize_confirm(self._ctx, draft, plan.booking_type)
                if plan.override_rules:
                    self._ctx.authorize("booking.override", draft)
                visibility.require(draft)  # creators are involved, so the ready-made model allows it (M3 spec §4.2)
            steps.lock_for_rules(self._ctx, s, workspace.id, [booking_type.id])
            quotas = lock_booking_quotas(self._ctx.db, s, workspace.id, [booking_type.id])
            self._ctx.db.lock_resources(s, list(resources))
            raise_issues(
                [
                    *steps.type_issues(template, None),
                    *field_issues,
                    *steps.business_issues(s, workspace.id, template, resources),
                ]
            )
            ensure_external_id_free(s, BookingSeries, data.external_id)
            planned = list(zip(occurrences, plans, strict=True))
            return self._insert(
                s, template, rule, time_zone, data.external_id, planned, resources, quotas, data.on_conflict
            )

    def update(
        self, id: uuid.UUID, patch: SeriesPatch, *, expected_version: int | None = None, dry_run: bool = False
    ) -> SeriesWrite:
        """A template change updates each requested or confirmed occurrence that hasn't started, in place. A schedule
        change (`rule`, `start`, `end` or `time_zone`) ends the series before its next occurrence that hasn't started
        and starts a new series there, which the answer is (M2 spec §7.4); schedule values sent back as stored
        aren't changes. Raises `SeriesRejected` (409, nothing changed) when an occurrence is rejected with `fail`, or
        every one with `skip`. `dry_run`: every check runs and nothing is kept (M5 spec §7.1)."""
        changes = patch.changes()
        asked = AskedGroups(self._ctx, lambda s: counted_people.of_changed_series(s, id, patch, self._ctx.now()))
        with self._ctx.write(dry_run=dry_run) as s:
            asked.bring(s)
            series = self._find(s, id, "booking.update")
            issues: list[Issue] = []
            resources = steps.lookup_resources(s, patch.resources, issues) if patch.resources is not None else {}
            raise_issues(issues)
            taken = steps.lock_for_rules(self._ctx, s, series.workspace_id, self._types(s, series))
            series = self._lock(s, series, expected_version)
            steps.require_rule_lock(s, taken, self._types(s, series))  # under the series' lock, they stay
            changes = _changed(series, changes)
            steps.guard_guest(self._ctx, s, changes.get("booked_for"), stored=series.booked_for)
            if _SCHEDULE & changes.keys():
                return self._reschedule(s, series, patch, changes, resources)
            return self._retemplate(s, series, patch, changes, resources)

    def delete(self, id: uuid.UUID, *, expected_version: int | None = None) -> None:
        """Delete the occurrences that haven't started, whatever their status, and the series; the started ones stay
        as plain bookings, without `series_id` and `recurrence_id` (M2 spec §7.4)."""
        with self._ctx.write() as s:
            series = self._lock(s, self._find(s, id, "booking.delete"), expected_version)
            now = self._ctx.now()
            occurrences = self._occurrences(s, series, now, upcoming=False)
            upcoming = [b for b in occurrences if not _started(b, now)]
            visibility = Visibility(self._ctx, s)
            befores = {b.id: booking_out(b) for b in occurrences}
            visibility.prime(befores.values())
            for before in befores.values():  # a started one is changed too: it leaves the series (M3 spec §4.2)
                visibility.require(before)
            for booking in upcoming:
                self._ctx.authorize("booking.delete", befores[booking.id])
            ids = [b.id for b in upcoming]
            lock_booking_quotas(self._ctx.db, s, series.workspace_id, [series.booking_type_id], ids)
            self._ctx.db.lock_resources(s, [a.resource_id for b in upcoming for a in b.allocations])
            before = _shown(s, series, now)
            known = of_series(s, series)
            knowns = {b.id: of_booking(s, b) for b in occurrences}
            _delete_bookings(s, upcoming)
            for booking in occurrences:
                if _started(booking, now):
                    booking.series_id = None
                    booking.recurrence_id = None
                    booking.version += 1
            s.flush()
            # The series' event, then each occurrence's: deleted, or changed (it leaves the series) (M3 spec §5.2).
            events.deleted(s, "series", before, workspace_id=series.workspace_id, facts=pair(known, None))
            for booking in occurrences:
                stored, had = befores[booking.id], knowns[booking.id]
                if not _started(booking, now):
                    events.deleted(s, "booking", stored, workspace_id=series.workspace_id, facts=pair(had, None))
                else:
                    after = booking_out(booking)
                    events.updated(s, "booking", stored, after, workspace_id=series.workspace_id, facts=pair(had, had))
            s.delete(series)

    # --- statuses (M2 spec §7.4) --------------------------------------------------------------------------------

    def approve(self, id: uuid.UUID, comment: str | None = None, *, expected_version: int | None = None) -> SeriesWrite:
        """Approve the series' stage of every requested occurrence that hasn't started and waits at it
        (`booking.approve` on each). The event is `series.approved` once no date is left waiting, else
        `series.stage_approved`."""
        return self._act(id, StatusAction.APPROVE, comment, expected_version)

    def decline(self, id: uuid.UUID, comment: str | None = None, *, expected_version: int | None = None) -> SeriesWrite:
        """Decline every requested occurrence that hasn't started and waits at the series' stage (`booking.approve` on
        each); dates approved ahead wait for their own stage's approvers."""
        return self._act(id, StatusAction.DECLINE, comment, expected_version)

    def cancel(self, id: uuid.UUID, comment: str | None = None, *, expected_version: int | None = None) -> SeriesWrite:
        """Cancel every requested or confirmed occurrence that hasn't started (`booking.cancel` on each); they join
        `excluded`."""
        return self._act(id, StatusAction.CANCEL, comment, expected_version)

    def _act(
        self, id: uuid.UUID, action: StatusAction, comment: str | None, expected_version: int | None
    ) -> SeriesWrite:
        """Act on every occurrence that hasn't started and is in a status the action applies to. Each is authorized
        before anything changes, so one refusal is a 403 with nothing changed. With nothing to act on, nothing
        changes, the version neither."""
        permission = PERMISSIONS[action]
        self._ctx.prepare_stages()  # whom a substitute stands in for, before the read (decision 20)
        with self._ctx.write() as s:
            series = self._lock(s, self._find(s, id, permission), expected_version)
            now = self._ctx.now()
            statuses = [status for status in BookingStatus if transition(action, status) is not None]
            targets = self._occurrences(s, series, now, statuses)
            stage = series_stages(s, [series.id], now)[series.id]
            if action is not StatusAction.CANCEL:  # the series' stage, not a date approved ahead (decision 5)
                targets = [b for b in targets if (at := current_stage(b)) is not None and at.key == stage]
            visibility = Visibility(self._ctx, s)
            series_before = series_out(series, stage=stage)
            befores = [booking_out(b) for b in targets]
            steps_of = [stage_step(b, action) for b in targets]
            visibility.prime(befores)
            for before in befores:
                visibility.require(before)
                self._ctx.authorize(permission, before)
            for before, (after, moved_to, _) in zip(befores, steps_of, strict=True):  # as saved (M3 spec §4.2)
                update = {"status": after.value, "approval_stage": moved_to, "version": before.version + 1}
                visibility.require(before.model_copy(update=update))
            # Approving keeps what the occurrences use; declining and cancelling drop it, under its quotas' locks.
            closing = TARGETS[action] not in ACTIVE_STATUSES
            if closing:
                ids = [b.id for b in targets]
                lock_booking_quotas(self._ctx.db, s, series.workspace_id, [series.booking_type_id], ids)
            acting = action is not StatusAction.CANCEL  # a substitute approves and declines (M8 spec §3.3)
            on_behalf = [stages.on_behalf_of(self._ctx, s, before) if acting else None for before in befores]
            for booking, (target, moved_to, at), for_user in zip(targets, steps_of, on_behalf, strict=True):
                booking.status = target.value
                booking.approval_stage = moved_to
                booking.version += 1
                record_status(s, booking.id, target, self._ctx.user.id, comment, stage=at, on_behalf_of=for_user)
                if closing:
                    drop_usage(s, booking.id)
            if action is StatusAction.CANCEL:
                add_excluded(series, [_recurrence_id(b) for b in targets])
            if targets:
                series.version += 1
            s.flush()
            defs = field_defs(series.booking_type.field_defs)
            stage_after = series_stages(s, [series.id], now)[series.id]
            if targets:  # with nothing to act on, nothing changed: no event (M3 spec §5.2)
                known = of_series(s, series)
                # Approved only when no date is left waiting, at any stage.
                done = "stage_approved" if action is StatusAction.APPROVE and stage_after is not None else DONE[action]
                after = series_out(series, defs, stage=stage_after)
                workspace_id = series.workspace_id
                for_user = next((user for user in on_behalf if user is not None), None)
                events.acted(
                    s, "series", done, series_before, after, workspace_id=workspace_id,
                    facts=pair(known, known, on_behalf_of=for_user), comment=comment,
                )  # fmt: skip
            bookings: list[BookingWrite] = []
            for booking, before, (target, _, _), for_user in zip(targets, befores, steps_of, on_behalf, strict=True):
                own = field_defs(booking.booking_type.field_defs)  # one changed alone may have a type of its own
                had = of_booking(s, booking)
                done = "stage_approved" if target is BookingStatus.REQUESTED else DONE[action]
                events.acted(
                    s, "booking", done, before, booking_out(booking, own), workspace_id=series.workspace_id,
                    facts=pair(had, had, on_behalf_of=for_user), comment=comment,
                )  # fmt: skip
                bookings.append(visibility.redacted(steps.answer(booking, own, [], None), own))
            shown = series_out(series, defs, stage=stage_after)
            write = SeriesWrite(**shown.model_dump(), bookings=bookings, skipped=[])
            return visibility.redacted(write, defs)

    # --- steps --------------------------------------------------------------------------------------------------

    def _find(self, s: OSSession, id: uuid.UUID, action: str) -> BookingSeries:
        """The series, once the user may view it (M3 spec §4.2) and `action` is allowed on its template as a booking,
        its first occurrence."""
        series = get_or_404(s, BookingSeries, id)
        Visibility(self._ctx, s).require(series_out(series))
        stage = series_stages(s, [series.id], self._ctx.now())[series.id]
        self._ctx.authorize(action, template_draft(series, self._ctx.plugins.field_types, stage))
        return series

    def _types(self, s: OSSession, series: BookingSeries) -> list[uuid.UUID]:
        """The series' type and those of its active occurrences: what a change to it may book (M8 spec §2.4)."""
        statement = select(Booking.booking_type_id).where(
            Booking.series_id == series.id, Booking.status.in_(ACTIVE_STATUSES)
        )
        return sorted({series.booking_type_id, *s.scalars(statement.distinct())})

    def _lock(self, s: OSSession, series: BookingSeries, expected_version: int | None) -> BookingSeries:
        """Lock the series' row and read it again, then compare `If-Match` with its version. Every series write locks
        the row first, and so do the writes to one occurrence that change its series (M2 spec §8.3)."""
        id = series.id
        self._ctx.db.lock_series(s, id)
        s.expire(series)
        fresh = s.get(BookingSeries, id, populate_existing=True)
        if fresh is None:
            raise NotFound(f"Series {id} not found")
        if expected_version is not None and fresh.version != expected_version:
            raise Stale(f"series {id} is at version {fresh.version}, not {expected_version}", code="series.stale")
        return fresh

    def _occurrences(
        self,
        s: OSSession,
        series: BookingSeries,
        now: datetime,
        statuses: Collection[BookingStatus] | None = None,
        *,
        upcoming: bool = True,
    ) -> list[Booking]:
        """The series' occurrences that haven't started (all of them, without `upcoming`), with one of `statuses`,
        locked in id order and read again; in `recurrence_id` order. One that was checked out counts as started (M8
        spec §5.1)."""
        statement = select(Booking.id).where(Booking.series_id == series.id)
        if upcoming:
            statement = statement.where(Booking.start_at > now, Booking.checked_out_at.is_(None))
        if statuses is not None:
            statement = statement.where(Booking.status.in_([status.value for status in statuses]))
        ids = list(s.scalars(statement))
        if not ids:
            return []
        self._ctx.db.lock_bookings(s, ids)
        fresh = select(Booking).where(Booking.id.in_(ids)).execution_options(populate_existing=True)
        found = [
            booking
            for booking in s.scalars(fresh)
            if booking.series_id == series.id
            and (not upcoming or not _started(booking, now))
            and (statuses is None or BookingStatus(booking.status) in statuses)
        ]
        return sorted(found, key=_recurrence_id)

    def _retemplate(
        self,
        s: OSSession,
        series: BookingSeries,
        patch: SeriesPatch,
        changes: Mapping[str, Any],
        resources: dict[uuid.UUID, Resource],
    ) -> SeriesWrite:
        """Change the template: the series' row, and each requested or confirmed occurrence that hasn't started, as
        an update of that booking with the same properties (M2 spec §7.4). Each occurrence keeps its type. The
        template's business rules are checked once, and again on each occurrence of another type (one changed alone)
        whose fields or resources change, with that type's; each occurrence whose resources or amounts change is
        checked on its own."""
        stored = _template(series, self._ctx.plugins.field_types)
        affected = self._occurrences(s, series, self._ctx.now(), ACTIVE_STATUSES)
        visibility = Visibility(self._ctx, s)
        series_before, series_known = _shown(s, series, self._ctx.now(), stored.defs), of_series(s, series)
        befores = [booking_out(b) for b in affected]
        visibility.prime(befores)
        for before in befores:
            visibility.require(before)
            self._ctx.authorize("booking.update", before)
        users = _users(s, stored, patch, affected)
        template = _patched(stored, patch, changes, users)
        template = replace(template, override_rules=patch.override_rules)
        # Private fields the user may not see keep their values, the template's and each occurrence's (M3 spec §4.3).
        sent = changes.get("fields")
        shown_series = series_out(series, stored.defs)
        fields, issues = visibility.written_fields(shown_series, series.fields, stored.defs, stored.defs, sent)
        if fields is not None:
            unseen = visibility.unseen_fields(shown_series, stored.defs, stored.defs)
            template = replace(template, fields=fields, unseen=unseen)
        if template.check_fields:  # fields whose type is unavailable keep their values (M4 spec §7)
            fields, found = kept_values(template.defs, template.types, series.fields, template.fields)
            template = replace(template, fields=fields)
            issues += found
        planned: list[tuple[Booking, steps.Plan]] = []
        for booking in affected:
            plan = _occurrence_plan(booking, template, patch, changes, users)
            shown = booking_out(booking, plan.defs)
            fields, found = visibility.written_fields(shown, booking.fields, plan.defs, plan.defs, sent)
            if fields is not None:
                plan = replace(plan, fields=fields, unseen=visibility.unseen_fields(shown, plan.defs, plan.defs))
            if plan.check_fields:
                # Each keeps its own value; one the series has counts as unchanged, as the occurrence may have
                # another (changed on its own).
                fields, more = kept_values(plan.defs, plan.types, booking.fields, plan.fields)
                _, changed_too = kept_values(plan.defs, plan.types, series.fields, plan.fields)
                plan = replace(plan, fields=fields)
                found = [*found, *(issue for issue in more if issue in changed_too)]
            issues += [issue for issue in found if issue not in issues]
            planned.append((booking, plan))
        # The template as it would be saved, though no occurrence may be left to change (M3 spec §4.2).
        draft = template.draft()
        self._ctx.authorize("booking.update", draft)
        visibility.require(draft)
        visibility.require_still_hidden(series_out(series, stored.defs), stored.defs, draft)
        for booking, plan in planned:
            draft = plan.draft()
            self._ctx.authorize("booking.update", draft)
            if plan.override_rules:
                self._ctx.authorize("booking.override", draft)
            visibility.require(draft)
            visibility.require_still_hidden(booking_out(booking, plan.defs), plan.defs, draft)
        ids = [b.id for b in affected]
        types = [series.booking_type_id, *(b.booking_type_id for b in affected)]
        quotas = lock_booking_quotas(self._ctx.db, s, series.workspace_id, types, ids)
        if patch.resources is None:
            resources = steps.load_resources(s, [r for r, _ in template.allocations])
        held = {a.resource_id for b in affected for a in b.allocations}
        self._ctx.db.lock_resources(s, [*resources, *held])
        resources = {**steps.load_resources(s, sorted(held - resources.keys())), **resources}
        # Amounts the template keeps aren't compared with the capacity again, as on a booking's update (spec §3.6).
        kept = set(stored.allocations)
        # The occurrences together after the change, those it leaves as stored too: each could have been lengthened
        # on its own, and each it changes is checked again below.
        length, covered = steps.series_coverage(s, series.id, but=ids)
        for _, plan in planned:
            length += plan.end - plan.start
            covered += steps.coverage(plan.start, plan.end, len({r for r, _ in plan.allocations}))
        raise_issues(
            [
                *steps.type_issues(template, (series.booking_type_id, series.tentative)),
                *issues,
                *steps.business_issues(
                    s, series.workspace_id, template, resources, kept=kept, held={r for r, _ in kept}
                ),
                *steps.together_issues(length, covered, ("rule",), ("rule",)),
            ]
        )
        external_id = changes.get("external_id", series.external_id)
        if external_id != series.external_id:
            ensure_external_id_free(s, BookingSeries, external_id, series.id)
        saved: list[BookingWrite] = []
        rejected: list[RejectedOccurrence] = []
        changed = False
        retyped = changes.keys() & {"fields", "resources"}
        recorded: list[tuple[BookingOut, BookingOut, Facts, Facts, list[str]]] = []
        read = SessionRead(self._ctx, s, series.workspace_id)  # one view for every occurrence (M8 spec §2.3)
        shared = steps.SeriesReads(s, series.workspace_id, quotas, [plan for _, plan in planned], ids)
        for (booking, plan), before in zip(planned, befores, strict=True):
            warnings: list[Any] = []
            usage = None
            held_now = [(a.resource_id, a.amount) for a in booking.allocations]
            try:
                if retyped and plan.booking_type.id != series.booking_type_id:
                    kept = set(held_now)
                    held = {r for r, _ in kept}  # its own type's resources, as it holds them (M10 spec §3.6)
                    raise_issues(steps.business_issues(s, series.workspace_id, plan, resources, kept=kept, held=held))
                if plan.allocations != held_now or plan.booked_for != booking.booked_for:
                    warnings, usage = steps.check(
                        self._ctx, s, booking.id, series.workspace_id, plan, resources, quotas, booking, read, shared
                    )
            except (ValidationFailed, Conflict) as error:
                rejected.append(_rejected(_as_occurrence(booking), error))
                continue
            version, had = booking.version, of_booking(s, booking)
            steps.apply(s, booking, plan, self._ctx.user.id)
            if usage is not None:
                write_usage(s, booking.id, usage)
                shared.ledger.written(booking.id, usage)
            changed = changed or booking.version != version
            after = booking_out(booking, plan.defs)
            known = facts(s, plan.booking_type, [r for r, _ in plan.allocations])
            recorded.append((before, after, had, known, steps.overridden(warnings)))
            saved.append(visibility.redacted(steps.answer(booking, plan.defs, warnings, None), plan.defs))
        if rejected and (patch.on_conflict == "fail" or not saved):
            raise SeriesRejected(f"{len(rejected)} of the series' {len(planned)} occurrences were rejected", rejected)
        if _write_template(s, series, template, external_id) or changed:
            series.version += 1
        s.flush()
        out = _shown(s, series, self._ctx.now(), template.defs)
        # The series' event, then each changed occurrence's; one that changed nothing appends nothing (M3 spec §5.2).
        known = facts(s, template.booking_type, [r for r, _ in template.allocations])
        workspace_id = series.workspace_id
        events.updated(s, "series", series_before, out, workspace_id=workspace_id, facts=pair(series_known, known))
        for before, after, had, now, codes in recorded:
            events.updated(
                s, "booking", before, after, workspace_id=workspace_id, facts=pair(had, now), overridden=codes
            )
        write = SeriesWrite(**out.model_dump(), bookings=saved, skipped=rejected)
        return visibility.redacted(write, template.defs)

    def _reschedule(
        self,
        s: OSSession,
        series: BookingSeries,
        patch: SeriesPatch,
        changes: Mapping[str, Any],
        resources: dict[uuid.UUID, Resource],
    ) -> SeriesWrite:
        """Change the schedule (M2 spec §7.4): the series ends before its next occurrence that hasn't started (the
        cut), and a new series starts there with the old template, the patch, the old creator and the external id.
        The old series' requested and confirmed occurrences from the cut on that haven't started are deleted; declined
        and cancelled ones stay with it, and so does one moved past now from an earlier place. The dates taken out of
        it from the cut on stay out of the new series: they join its `excluded`. The old rule gets `UNTIL` the local
        day before the cut, and if the old series has no booking left, it goes.
        """
        now = self._ctx.now()
        old, old_known = _shown(s, series, now), of_series(s, series)
        upcoming = self._occurrences(s, series, now, ACTIVE_STATUSES)
        cut = _cut(s, series, now)
        affected = [] if cut is None else [b for b in upcoming if _recurrence_id(b) >= cut]
        old_zone = zone(series.time_zone)
        time_zone: str = changes.get("time_zone", series.time_zone)
        new_zone = zone(time_zone)
        rule, occurrences = _restart(series, changes, cut, now, old_zone, new_zone)
        taken = _taken_dates(series, cut, old_zone) | _handed_over_dates(s, series, now, old_zone)
        excluded = [o.recurrence_id for o in occurrences if local_date(o.recurrence_id, new_zone) in taken]
        stored = _template(series, self._ctx.plugins.field_types)
        template = _patched(stored, patch, changes, _users(s, stored, patch, []))
        template = replace(
            template, start=occurrences[0].start, end=occurrences[0].end, override_rules=patch.override_rules
        )
        visibility = Visibility(self._ctx, s)
        # Private fields the user may not see keep their values, as on a template change (M3 spec §4.3).
        shown_series = series_out(series, stored.defs)
        fields, private_issues = visibility.written_fields(
            shown_series, series.fields, stored.defs, stored.defs, changes.get("fields")
        )
        if fields is not None:
            unseen = visibility.unseen_fields(shown_series, stored.defs, stored.defs)
            template = replace(template, fields=fields, unseen=unseen)
        if template.check_fields:  # fields whose type is unavailable keep their values (M4 spec §7)
            fields, found = kept_values(template.defs, template.types, series.fields, template.fields)
            template = replace(template, fields=fields)
            private_issues += found
        occurrences = [o for o in occurrences if local_date(o.recurrence_id, new_zone) not in taken]
        _covering(occurrences, template.allocations)
        plans = [replace(template, start=o.start, end=o.end) for o in occurrences]
        befores = [booking_out(b) for b in affected]
        visibility.prime(befores)
        for before in befores:
            visibility.require(before)
            self._ctx.authorize("booking.delete", before)
        # The new series' template as it would be saved, though every date of it may be taken (M3 spec §4.2).
        for plan in [template, *plans]:
            draft = plan.draft()
            self._ctx.authorize("booking.create", draft)
            if plan.override_rules:
                self._ctx.authorize("booking.override", draft)
            visibility.require(draft)
        visibility.require_still_hidden(series_out(series, stored.defs), stored.defs, template.draft())
        ids = [b.id for b in affected]
        quotas = lock_booking_quotas(self._ctx.db, s, series.workspace_id, [series.booking_type_id], ids)
        if patch.resources is None:
            resources = steps.load_resources(s, [r for r, _ in template.allocations])
        self._ctx.db.lock_resources(s, [*resources, *(a.resource_id for b in affected for a in b.allocations)])
        raise_issues(
            [
                *steps.type_issues(template, None),  # new occurrences, as on a create
                *private_issues,
                *steps.business_issues(s, series.workspace_id, template, resources),
            ]
        )
        external_id: str | None = changes.get("external_id", series.external_id)
        changed = series.external_id is not None
        series.external_id = None  # it moves to the new series
        s.flush()
        ensure_external_id_free(s, BookingSeries, external_id)
        knowns = [of_booking(s, b) for b in affected]
        people = PersonGroups(self._ctx, s)
        # The new dates take the old ones' place, also in the groups of someone the host knows nothing of any more.
        counted = people.stored(template.booked_for, ids) if any(quota.per == "group" for quota in quotas) else {}
        _delete_bookings(s, affected)
        if cut is not None:
            until = local_date(cut, old_zone) - timedelta(days=1)
            series.rule = replace(parse_rule(series.rule), until=until, count=None).text
            changed = True
        # The old series' event and its deleted occurrences', then the new series' and its own (M3 spec §5.2).
        workspace_id = series.workspace_id
        if s.scalar(select(Booking.id).where(Booking.series_id == series.id).limit(1)) is None:
            events.deleted(s, "series", old, workspace_id=workspace_id, facts=pair(old_known, None))
            s.delete(series)
        else:
            if changed:
                series.version += 1
            s.flush()
            after = _shown(s, series, now)
            events.updated(s, "series", old, after, workspace_id=workspace_id, facts=pair(old_known, old_known))
        for before, had in zip(befores, knowns, strict=True):
            events.deleted(s, "booking", before, workspace_id=workspace_id, facts=pair(had, None))
        s.flush()
        planned = list(zip(occurrences, plans, strict=True))
        with people.keeping(template.booked_for, {group for groups in counted.values() for group in groups}):
            return self._insert(
                s, template, rule, time_zone, external_id, planned, resources, quotas, patch.on_conflict, excluded
            )

    def _insert(
        self,
        s: OSSession,
        template: steps.Plan,
        rule: RecurrenceRule,
        time_zone: str,
        external_id: str | None,
        planned: list[tuple[Occurrence, steps.Plan]],
        resources: dict[uuid.UUID, Resource],
        quotas: list[Quota],
        on_conflict: SeriesConflictMode,
        excluded: Collection[datetime] = (),
    ) -> SeriesWrite:
        """Add the series' row, then each occurrence that passes its check (M2 spec §7.3). `excluded`: occurrences
        taken out from the start, with no booking planned. Raises `SeriesRejected` when an occurrence is rejected with
        `fail`, or every one with `skip`: the transaction then saves nothing."""
        series = BookingSeries(
            id=uuid7(),
            workspace_id=template.booking_type.workspace_id,
            booking_type_id=template.booking_type.id,
            rule=rule.text,
            time_zone=time_zone,
            start_at=template.start,
            end_at=template.end,
            fields=visible_values(template.defs, template.fields),
            description=template.description,
            meta=template.metadata,
            external_id=external_id,
            created_by=template.created_by,
            booked_for=template.booked_for,
            tentative=template.tentative,
            version=1,
            excluded=[],
            allocations=[BookingSeriesResource(resource_id=r, amount=a) for r, a in template.allocations],
        )
        s.add(series)
        s.flush()
        saved, skipped, made = self._save(s, series, planned, resources, quotas)
        if skipped and (on_conflict == "fail" or not saved):
            raise SeriesRejected(f"{len(skipped)} of the series' {len(planned)} occurrences were rejected", skipped)
        add_excluded(series, [*excluded, *(o.recurrence_id for o in skipped)])
        s.flush()
        out = _shown(s, series, self._ctx.now(), template.defs)
        # The series' event, then each saved occurrence's (M3 spec §5.2); they share the template's facts.
        known = pair(None, facts(s, template.booking_type, [r for r, _ in template.allocations]))
        events.created(s, "series", out, workspace_id=series.workspace_id, facts=known)
        for booking, codes in made:
            events.created(s, "booking", booking, workspace_id=series.workspace_id, facts=known, overridden=codes)
        write = SeriesWrite(**out.model_dump(), bookings=saved, skipped=skipped)
        return Visibility(self._ctx, s).redacted(write, template.defs)

    def _save(
        self,
        s: OSSession,
        series: BookingSeries,
        planned: list[tuple[Occurrence, steps.Plan]],
        resources: dict[uuid.UUID, Resource],
        quotas: list[Quota],
    ) -> tuple[list[BookingWrite], list[RejectedOccurrence], list[tuple[BookingOut, list[str]]]]:
        """Check each occurrence in date order and save it if it passes, before the next one is checked. Returns the
        answers, the rejected occurrences, and each saved one's output and overridden findings, for its event."""
        visibility = Visibility(self._ctx, s)
        saved: list[BookingWrite] = []
        rejected: list[RejectedOccurrence] = []
        made: list[tuple[BookingOut, list[str]]] = []
        read = SessionRead(self._ctx, s, series.workspace_id)  # one view for every occurrence (M8 spec §2.3)
        shared = steps.SeriesReads(s, series.workspace_id, quotas, [plan for _, plan in planned])
        for occurrence, plan in planned:
            booking_id = uuid7()
            try:
                warnings, usage = steps.check(
                    self._ctx, s, booking_id, series.workspace_id, plan, resources, quotas, read=read, shared=shared
                )
            except (ValidationFailed, Conflict) as error:
                rejected.append(_rejected(occurrence, error))
                continue
            booking = steps.insert(
                s, booking_id, plan, usage, series_id=series.id, recurrence_id=occurrence.recurrence_id
            )
            shared.ledger.written(booking_id, usage)
            made.append((booking_out(booking, plan.defs), steps.overridden(warnings)))
            saved.append(visibility.redacted(steps.answer(booking, plan.defs, warnings, None), plan.defs))
        return saved, rejected, made

    # `list` comes last: as a class attribute it would shadow the builtin in the signatures above.
    def list(
        self,
        workspace_id: uuid.UUID | None = None,
        *,
        external_id: str | None = None,
        mine: bool = False,
        approvable: bool = False,
        limit: int = 100,
        cursor: str | None = None,
    ) -> Page[SeriesOut]:
        """A workspace's series, oldest first; with `external_id`, only that one. Across workspaces (M7 spec §3.5):
        `mine` keeps the user's own series (made by them, for them, or on their row), `approvable` those with a
        requested occurrence that hasn't started (what approving acts on) and that the user may approve as a series.
        Without `workspace_id`, one of them is needed, and the list searches every workspace the user may view
        (`mine`) or approve in (`approvable`)."""
        check_filters(external_id=external_id)
        require_scope(workspace_id, mine=mine, approvable=approvable)
        self._ctx.prepare_stages()  # whom a substitute stands in for, before the read (decision 20)
        with self._ctx.read() as s:
            action = "workspace.approve" if approvable else "workspace.view"
            if workspace_id is not None:
                workspace = workspace_out(get_or_404(s, Workspace, workspace_id))
                self._ctx.authorize("workspace.view", workspace)
                scope = Searched([workspace_id] if self._ctx.allowed(action, workspace) else [])
            else:
                scope = searched(self._ctx, s, "workspace.view", action)
            base = select(BookingSeries)
            if (clause := scope.where(BookingSeries)) is not None:
                base = base.where(clause)
            if external_id is not None:
                base = base.where(BookingSeries.external_id == external_id)
            if mine:
                base = base.where(mine_clause(s, BookingSeries, self._ctx.user.id))
            if approvable:
                waiting = select(Booking.series_id).where(
                    Booking.series_id.is_not(None),
                    Booking.status == BookingStatus.REQUESTED.value,
                    Booking.start_at > self._ctx.now(),
                )
                base = base.where(BookingSeries.id.in_(waiting))
            types = select(BookingType)
            if (clause := scope.where(BookingType)) is not None:
                types = types.where(clause)
            defs = {t.id: field_defs(t.field_defs) for t in s.scalars(types)}
            visibility = Visibility(self._ctx, s)
            stages: dict[uuid.UUID, str | None] = {}
            now = self._ctx.now()

            def prime(rows: Sequence[BookingSeries]) -> None:  # each batch's stages in one query
                stages.update(series_stages(s, [x.id for x in rows], now))
                visibility.prime_rows(rows)

            page = paginate(
                s,
                base,
                BookingSeries,
                limit=limit,
                cursor=cursor,
                convert=lambda x: series_out(x, defs[x.booking_type_id], stage=stages.get(x.id)),
                keep=(lambda x: visibility.may("booking.approve", x)) if approvable else visibility.booking,
                prime=prime,
            )
            items = [visibility.redacted(x, defs[x.booking_type_id]) for x in page.items]
            return Page[SeriesOut](items=items, next_cursor=page.next_cursor)


# --- the template ---------------------------------------------------------------------------------------------------


_SERIES_ACTIONS: tuple[SeriesAction, ...] = ("update", "delete", "cancel", "approve")


def series_actions(ctx: Context, template: BookingDraft) -> list[SeriesAction]:
    """What the hook allows the user on a series, asked on its template as the series routes ask (M5 spec §7.1)."""
    return [name for name in _SERIES_ACTIONS if ctx.allowed(f"booking.{name}", template)]


def _shown(s: OSSession, series: BookingSeries, now: datetime, defs: Sequence[FieldDef] | None = None) -> SeriesOut:
    """The series as the API shows it, with its approval stage."""
    return series_out(series, defs, stage=series_stages(s, [series.id], now)[series.id])


def template_draft(series: BookingSeries, types: Mapping[str, CustomFieldType], stage: str | None) -> BookingDraft:
    """The series' template as the booking the hook is asked about for the series' actions (`_find`), at the series'
    approval `stage` when it has one (`series_stages`)."""
    draft = _template(series, types).draft()
    return draft if stage is None else draft.model_copy(update={"approval_stage": stage})


def _template(series: BookingSeries, types: Mapping[str, CustomFieldType]) -> steps.Plan:
    """The series' template as a booking plan: its first occurrence, as a new occurrence would be saved. `types`:
    the active plugins' field types."""
    booking_type = series.booking_type
    return steps.Plan(
        booking_type=booking_type,
        defs=field_defs(booking_type.field_defs),
        start=series.start_at,
        end=series.end_at,
        allocations=[(a.resource_id, a.amount) for a in series.allocations],
        fields=series.fields,
        check_fields=False,
        description=series.description,
        metadata=series.meta,
        external_id=None,
        status=initial_status(Approval(booking_type.approval)),
        created_by=series.created_by,
        booked_for=series.booked_for,
        types=types,
        tentative=series.tentative,
    )


def _users(
    s: OSSession, template: steps.Plan, patch: SeriesPatch, occurrences: Sequence[Booking]
) -> dict[uuid.UUID, str]:
    """The users of every resource a template change reads: the template's, the patch's and the occurrences'."""
    ids = [r for r, _ in template.allocations]
    ids += [a.resource_id for a in patch.resources or ()]
    ids += [a.resource_id for b in occurrences for a in b.allocations]
    return access.users_of(s, ids)


def _follow(
    stored: str | None,
    before: Sequence[tuple[uuid.UUID, Any]],
    after: Sequence[tuple[uuid.UUID, Any]],
    changes: Mapping[str, Any],
    users: Mapping[uuid.UUID, str],
) -> str | None:
    """`booked_for` after a template change (M3 spec §2.2): the sent one; else it follows the row."""
    if "booked_for" in changes:
        return changes["booked_for"]
    return access.followed_booked_for(stored, (r for r, _ in before), (r for r, _ in after), users)


def _patched(
    template: steps.Plan, patch: SeriesPatch, changes: Mapping[str, Any], users: Mapping[uuid.UUID, str]
) -> steps.Plan:
    """The template with the patch's template properties; new fields are checked."""
    allocations = (
        steps.resolve(patch.resources, template.booking_type) if patch.resources is not None else template.allocations
    )
    return replace(
        template,
        allocations=allocations,
        fields=changes.get("fields", template.fields),
        check_fields="fields" in changes,
        description=changes.get("description", template.description),
        metadata=changes.get("metadata", template.metadata),
        booked_for=_follow(template.booked_for, template.allocations, allocations, changes, users),
        tentative=changes.get("tentative", template.tentative),
    )


def _occurrence_plan(
    booking: Booking,
    template: steps.Plan,
    patch: SeriesPatch,
    changes: Mapping[str, Any],
    users: Mapping[uuid.UUID, str],
) -> steps.Plan:
    """An occurrence after a template change: the changed properties from the template, the rest its own, and the
    status an update of the booking would give it (M2 spec §4.3). It keeps its type, which may be one of its own:
    new resources then take that type's default amount, and new fields its field definitions. Its `booked_for`
    follows its own row (M3 spec §2.2)."""
    booking_type = booking.booking_type
    stored = [(a.resource_id, a.amount) for a in booking.allocations]
    allocations = steps.resolve(patch.resources, booking_type) if patch.resources is not None else stored
    booked_for = _follow(booking.booked_for, stored, allocations, changes, users)
    status = updated_status(
        BookingStatus(booking.status),
        Approval(booking_type.approval),
        changed=allocations != stored or booked_for != booking.booked_for,
        type_changed=False,
    )
    return steps.Plan(
        booking_type=booking_type,
        defs=template.defs if booking_type.id == template.booking_type.id else field_defs(booking_type.field_defs),
        start=booking.start_at,
        end=booking.end_at,
        allocations=allocations,
        fields=template.fields if "fields" in changes else booking.fields,
        check_fields="fields" in changes,
        description=template.description if "description" in changes else booking.description,
        metadata=template.metadata if "metadata" in changes else booking.meta,
        external_id=booking.external_id,
        status=status,
        created_by=booking.created_by,
        booked_for=booked_for,
        types=template.types,
        override_rules=template.override_rules,
        # The template's, where the occurrence's own type allows it; its own otherwise.
        tentative=(template.tentative and booking_type.tentative) if "tentative" in changes else booking.tentative,
    )


def _write_template(s: OSSession, series: BookingSeries, template: steps.Plan, external_id: str | None) -> bool:
    """Write a template change to the series' row; returns whether anything changed."""
    new = {
        "fields": visible_values(template.defs, template.fields) if template.check_fields else series.fields,
        "description": template.description,
        "meta": template.metadata,
        "external_id": external_id,
        "booked_for": template.booked_for,
        "tentative": template.tentative,
    }
    changed = [name for name, value in new.items() if getattr(series, name) != value]
    for name in changed:
        setattr(series, name, new[name])
    if [(a.resource_id, a.amount) for a in series.allocations] == template.allocations:
        return bool(changed)
    series.allocations.clear()
    s.flush()
    series.allocations.extend(BookingSeriesResource(resource_id=r, amount=a) for r, a in template.allocations)
    return True


# --- the schedule ---------------------------------------------------------------------------------------------------


def _cut(s: OSSession, series: BookingSeries, now: datetime) -> datetime | None:
    """The `recurrence_id` of the series' next occurrence that hasn't started (M2 spec §7.4): the first place in its
    pattern after now whose booking, whatever its status, starts after now, or that is excluded. An occurrence moved
    past now from an earlier place doesn't count, and neither does a place past the rule's `UNTIL` (what stayed with
    a series a schedule change ended); None when no place is left."""
    statement = select(Booking.recurrence_id).where(
        Booking.series_id == series.id,
        Booking.recurrence_id > now,
        Booking.start_at > now,
        Booking.checked_out_at.is_(None),  # handed over: as if started (M8 spec §5.1)
    )
    upcoming = [t for t in s.scalars(statement) if t is not None]
    excluded = [t for t in map(datetime.fromisoformat, series.excluded) if t > now]
    until = parse_rule(series.rule).until
    tz = zone(series.time_zone)
    return min((t for t in upcoming + excluded if until is None or local_date(t, tz) <= until), default=None)


def _started(booking: Booking, now: datetime) -> bool:
    """Started, or handed over: a series write leaves it as it is (M8 spec §5.1)."""
    return booking.start_at <= now or booking.checked_out_at is not None


def _handed_over_dates(s: OSSession, series: BookingSeries, now: datetime, tz: ZoneInfo) -> set[date]:
    """The local dates of the series' occurrences checked out before they start: they stay with the old series, so
    the series that goes on after a schedule change leaves their dates out."""
    statement = select(Booking.recurrence_id).where(
        Booking.series_id == series.id, Booking.start_at > now, Booking.checked_out_at.is_not(None)
    )
    return {local_date(t, tz) for t in s.scalars(statement) if t is not None}


def _taken_dates(series: BookingSeries, cut: datetime | None, tz: ZoneInfo) -> set[date]:
    """The local dates of the occurrences taken out of the series from the cut on: they stay out of the series that
    goes on from there (M2 spec §7.4)."""
    if cut is None:
        return set()
    return {local_date(t, tz) for t in map(datetime.fromisoformat, series.excluded) if t >= cut}


def _restart(
    series: BookingSeries,
    changes: Mapping[str, Any],
    cut: datetime | None,
    now: datetime,
    old_zone: ZoneInfo,
    new_zone: ZoneInfo,
) -> tuple[RecurrenceRule, list[Occurrence]]:
    """The new series' rule and occurrences after a schedule change (M2 spec §7.4).

    It starts at the patch's `start`, which must be after now (`series.start_in_past`: what has started stays as it
    is), else on the cut's local date at the template's wall-clock time, read in the new zone: a zone further east
    can put that before now, which is `series.start_in_past` too, so the patch must give a start. The patch's `end` is
    read against the template's start it comes with, the patch's or the stored one, so a lone `end` changes the
    length; without one, the template's local length stays. Without a new rule, a `COUNT` rule keeps the count that
    remained from the cut on. Without a cut (every occurrence has started), the patch must give a start:
    `series.all_started`.
    """
    given_start: datetime | None = changes.get("start")
    given_end: datetime | None = changes.get("end")
    raise_issues(calendar_range_issues(given_start or series.start_at, given_end or series.end_at, ("start", "end")))
    old_start = series.start_at.astimezone(old_zone).replace(tzinfo=None)
    local_length = series.end_at.astimezone(old_zone).replace(tzinfo=None) - old_start
    elapsed = series.end_at - series.start_at
    issues: list[Issue] = []
    if given_start is not None:
        if given_start <= now:
            issues.append(Issue("series.start_in_past", ("start",)))
        local_start = given_start.astimezone(new_zone).replace(tzinfo=None)
    elif cut is not None:
        local_start = datetime.combine(local_date(cut, old_zone), old_start.time())
    else:
        raise ValidationFailed([Issue("series.all_started", ("start",))])
    if given_end is not None:
        base = given_start or series.start_at
        local_length = given_end.astimezone(new_zone).replace(tzinfo=None) - base.astimezone(new_zone).replace(
            tzinfo=None
        )
        elapsed = given_end - base
        if elapsed <= timedelta(0):
            issues.append(Issue("booking.end_before_start", ("end",)))
    old_rule = parse_rule(series.rule)
    rule: RecurrenceRule | None = old_rule
    if "rule" in changes:
        rule = _parse(changes["rule"], issues)
    elif old_rule.count is not None and cut is not None:
        day = local_date(cut, old_zone)
        stored = expand(old_rule, series.start_at, series.end_at, old_zone)
        rule = replace(old_rule, count=sum(1 for o in stored if local_date(o.recurrence_id, old_zone) >= day))
    raise_issues(issues)
    assert rule is not None
    checked = rule
    occurrences = _expanded(lambda: expand_local(checked, local_start, local_length, elapsed, new_zone))
    if occurrences[0].start <= now:
        raise ValidationFailed([Issue("series.start_in_past", ("start",))])
    return checked, occurrences


def _changed(series: BookingSeries, changes: Mapping[str, Any]) -> dict[str, Any]:
    """The patch's changes without the schedule values (and `tentative`) it repeats as stored, so a client that sends
    a whole series back changes its schedule only where a value differs. A rule is the same when it reads the same."""
    stored = {
        "start": series.start_at,
        "end": series.end_at,
        "time_zone": series.time_zone,
        "tentative": series.tentative,
    }
    result: dict[str, Any] = {}
    for name, value in changes.items():
        if name in stored and value == stored[name]:
            continue
        if name == "rule":
            try:
                if parse_rule(value).text == series.rule:
                    continue
            except RuleError:
                pass  # a change, which `_restart` refuses
        result[name] = value
    return result


def _expand(data: SeriesIn, time_zone: str) -> tuple[RecurrenceRule, list[Occurrence]]:
    """Read the rule and expand it from the template's times in `time_zone` (M2 spec §7.2). The times are checked
    first: `end` after `start`, both within the years 2 to 9998, as local times need. The rule's problems are 422 at
    `("rule",)`: `series.invalid_rule`, `series.too_long` or `series.empty`."""
    issues = calendar_range_issues(data.start, data.end, ("start", "end"))
    if not issues and data.end <= data.start:
        issues.append(Issue("booking.end_before_start", ("end",)))
    rule = _parse(data.rule, issues)
    raise_issues(issues)
    assert rule is not None
    checked = rule
    return checked, _expanded(lambda: expand(checked, data.start, data.end, zone(time_zone)))


def _parse(text: str, issues: list[Issue]) -> RecurrenceRule | None:
    try:
        return parse_rule(text)
    except RuleError as error:
        issues.append(Issue("series.invalid_rule", ("rule",), {"reason": error.reason, "part": error.part}))
        return None


def _expanded(run: Callable[[], list[Occurrence]]) -> list[Occurrence]:
    """Run an expansion; its limits are 422s at `("rule",)`: `series.too_long` or `series.empty`. Then the
    occurrences' lengths, before anything walks their days: `booking.too_long` at `("end",)` for one longer than a
    booking may be, `series.too_long_together` at `("rule",)` when together they last longer than that (each is
    checked and counted against quotas day by day)."""
    try:
        occurrences = run()
    except SeriesTooLong as error:
        limits = {"max_occurrences": MAX_OCCURRENCES, "max_years": MAX_SPAN_YEARS}
        raise ValidationFailed([Issue("series.too_long", ("rule",), limits)]) from error
    except SeriesEmpty as error:
        raise ValidationFailed([Issue("series.empty", ("rule",), {"max_years": MAX_SPAN_YEARS})]) from error
    lengths = [o.end - o.start for o in occurrences]
    if max(lengths) > steps.MAX_LENGTH:
        raise ValidationFailed([Issue("booking.too_long", ("end",), {"max": steps.MAX_LENGTH_TEXT})])
    if sum(lengths, timedelta(0)) > steps.MAX_LENGTH:
        raise ValidationFailed([Issue("series.too_long_together", ("rule",), {"max_years": steps.MAX_LENGTH_YEARS})])
    return occurrences


def _covering(occurrences: Sequence[Occurrence], allocations: steps.Allocations) -> None:
    """`series.too_large` at `("rule",)` when the occurrences cover the template's resources longer together than a
    booking may last, each counted at least a day (`steps.coverage`); before anything walks their days."""
    resources = len({resource_id for resource_id, _ in allocations})
    covered = sum((steps.coverage(o.start, o.end, resources) for o in occurrences), timedelta(0))
    raise_issues(steps.together_issues(timedelta(0), covered, ("rule",), ("rule",)))


# --- occurrences ----------------------------------------------------------------------------------------------------


def _recurrence_id(booking: Booking) -> datetime:
    assert booking.recurrence_id is not None  # an occurrence has both `series_id` and `recurrence_id`
    return booking.recurrence_id


def _as_occurrence(booking: Booking) -> Occurrence:
    return Occurrence(recurrence_id=_recurrence_id(booking), start=booking.start_at, end=booking.end_at)


def _delete_bookings(s: OSSession, bookings: Collection[Booking]) -> None:
    """Delete bookings with their history and quota usage (M2 spec §5.3); the caller holds their quotas' locks. The
    rows that point at them go first, so the deletes flush in an order the foreign keys accept."""
    for booking in bookings:
        drop_usage(s, booking.id)
    drop_history(s, [b.id for b in bookings])
    for booking in bookings:
        s.delete(booking)
    s.flush()


def _rejected(occurrence: Occurrence, error: ValidationFailed | Conflict) -> RejectedOccurrence:
    """The occurrence with the problem a single booking at its times would have got (spec §5.6)."""
    errors: list[OccurrenceIssue] | None = None
    conflicts: list[dict[str, object]] | None = None
    if isinstance(error, ValidationFailed):
        errors = [
            OccurrenceIssue(
                code=i.code, path=list(i.path), params=to_json_value(dict(i.params)), overridable=i.overridable
            )
            for i in error.issues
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
