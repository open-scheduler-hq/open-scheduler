"""Booking operations: the order of checks (spec §4.7, M2 spec §8.1), the write lock (§3.5), the check (§3.3) and
the statuses (M2 spec §5).

A write runs in one transaction: look up → authorize → body references → lock the booking and read it again → lock
its resources (as just read) and the new ones → If-Match → business rules → the `validate_booking` plugins (built-in
capacity, booking-type rules, blocked periods and quotas, plus installed ones) → write. The ORM booking is not touched
before the check, so autoflush can't leak the new values into the queries the check makes. The steps themselves are in
`booking_steps`, which series use too.
"""

import uuid
from collections.abc import Collection, Iterable, Mapping, Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import select

from ..engine import ACTIVE_STATUSES, BookingStatus
from ..engine.fields import FieldDef, Issue, kept_values, visible_values
from ..engine.statuses import Approval, StatusAction, approve_needed, initial_status, updated_status
from ..errors import Forbidden, NotFound, Stale, ValidationFailed
from ..ids import uuid7
from ..schemas import (
    BookingIn,
    BookingOut,
    BookingPage,
    BookingPatch,
    BookingWrite,
    HistoryPage,
    StatusChangeOut,
    WarningOut,
)
from ..storage.models import Booking, BookingResource, BookingStatusChange, BookingType, Quota, Resource, Workspace
from ..storage.tenant import OSSession
from . import access, counted_people, events, stages
from . import booking_steps as steps
from .across import Searched, require_scope, searched
from .across import mine as mine_clause
from .booking_status import (
    DONE,
    PERMISSIONS,
    TARGETS,
    checked_out,
    drop_history,
    ensure_active,
    ensure_not_out,
    exclude_occurrence,
    is_out,
    record_status,
    stage_step,
    stale_stage,
)
from .context import (
    Context,
    check_filters,
    check_window,
    ensure_external_id_free,
    field_defs,
    get_or_404,
    lookup_shared,
    paginate,
    raise_issues,
)
from .convert import booking_out, status_change_out, workspace_out
from .event_facts import facts, of_booking, pair
from .person_groups import AskedGroups
from .quota_usage import Usage, drop_usage, lock_booking_quotas, stored_usage, write_usage
from .timeline import booking_actions
from .users import name_users
from .visibility import Visibility

__all__ = ["Bookings"]

_BATCH = 500  # ids per IN list


class Bookings:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    # --- reading ------------------------------------------------------------------------------------------------

    def get(self, id: uuid.UUID) -> BookingOut:
        """`workspace.view`, then `booking.view` (403); private fields only with `booking.view_private` (M3 §4.4)."""
        with self._ctx.read() as s:
            booking = get_or_404(s, Booking, id)
            workspace = get_or_404(s, Workspace, booking.workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            defs = field_defs(booking.booking_type.field_defs)
            shown = booking_out(booking, defs, now=self._ctx.now())
            visibility = Visibility(self._ctx, s)
            visibility.require(shown)
            return visibility.redacted(shown, defs)

    def get_many(self, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, BookingOut]:
        """The bookings among `ids`, each as `get` gives it, read together; one that doesn't exist, or that the user may
        not see (`get` would refuse it), is left out."""
        wanted = list(set(ids))
        found: dict[uuid.UUID, BookingOut] = {}
        viewable: dict[uuid.UUID, bool] = {}
        defs: dict[uuid.UUID, list[FieldDef]] = {}
        now = self._ctx.now()
        with self._ctx.read() as s:
            visibility = Visibility(self._ctx, s)
            for first in range(0, len(wanted), _BATCH):
                rows = list(s.scalars(select(Booking).where(Booking.id.in_(wanted[first : first + _BATCH]))))
                spaces = {row.workspace_id for row in rows} - viewable.keys()
                for space in s.scalars(select(Workspace).where(Workspace.id.in_(spaces))) if spaces else ():
                    viewable[space.id] = self._ctx.allowed("workspace.view", workspace_out(space))
                kinds = {row.booking_type_id for row in rows} - defs.keys()
                for kind in s.scalars(select(BookingType).where(BookingType.id.in_(kinds))) if kinds else ():
                    defs[kind.id] = field_defs(kind.field_defs)  # kept, so each row's type isn't read again
                rows = [row for row in rows if viewable.get(row.workspace_id, False)]
                visibility.prime_rows(rows)
                for row in rows:
                    shown = booking_out(row, defs[row.booking_type_id], now=now)
                    if visibility.booking(shown):
                        found[row.id] = visibility.redacted(shown, defs[row.booking_type_id])
        return found

    # --- writing ------------------------------------------------------------------------------------------------

    def remind(self, id: uuid.UUID) -> None:
        """Emit `booking.reminded` about the booking, for a plugin only: a job of its kind, or a write made through it
        (`as_plugin`), as products' reminders are (M10 spec §3.12). The event says nothing else, and the booking, its
        `version` included, is unchanged; the plugin's notice kind tells its own reminders by the event's actor or `via`
        and the booking's workspace. 403 `plugin.only` for anyone else; 404 for a booking not in the tenant."""
        with self._ctx.write() as s:
            if not self._ctx.writes_as_plugin(s):
                raise Forbidden("only a plugin may remind about a booking", code="plugin.only")
            booking = get_or_404(s, Booking, id)
            out = booking_out(booking, now=self._ctx.now())
            known = of_booking(s, booking)
            facts = pair(known, known)
            events.acted(s, "booking", "reminded", out, out, workspace_id=booking.workspace_id, facts=facts)

    def create(self, data: BookingIn, *, dry_run: bool = False) -> BookingWrite:
        """`dry_run`: run every check and save nothing; the answer adds `usage` (M2 spec §8.5)."""
        asked = AskedGroups(self._ctx, lambda s: counted_people.of_new_booking(s, data, self._ctx.user.id))
        with self._ctx.write(dry_run=dry_run) as s:
            asked.bring(s)
            issues: list[Issue] = []
            # held while it can't become a prototype (M10 spec §3.6)
            booking_type = lookup_shared(s, BookingType, data.booking_type_id, ("booking_type_id",), issues)
            resources = steps.lookup_resources(s, data.resources, issues)
            raise_issues(issues)
            assert booking_type is not None
            default = initial_status(Approval(booking_type.approval))
            allocations = steps.resolve(data.resources, booking_type)
            if "booked_for" in data.model_fields_set:
                booked_for = data.booked_for
                steps.guard_guest(self._ctx, s, booked_for)
            else:
                booked_for = access.default_booked_for(s, [r for r, _ in allocations], self._ctx.user.id)
            defs = field_defs(booking_type.field_defs)
            types = self._ctx.plugins.field_types
            fields, field_issues = kept_values(defs, types, {}, data.fields)  # M4 spec §7
            plan = steps.Plan(
                booking_type=booking_type,
                defs=defs,
                start=data.start,
                end=data.end,
                allocations=allocations,
                fields=fields,
                check_fields=True,
                description=data.description,
                metadata=data.metadata,
                external_id=data.external_id,
                status=BookingStatus(data.status) if data.status is not None else default,
                created_by=self._ctx.user.id,
                booked_for=booked_for,
                types=types,
                override_rules=data.override_rules,
                tentative=data.tentative,
            )
            draft = plan.draft()
            self._ctx.authorize("booking.create", draft)
            if approve_needed(default, plan.status):
                steps.authorize_confirm(self._ctx, draft, plan.booking_type)
            if plan.override_rules:
                self._ctx.authorize("booking.override", draft)
            visibility = Visibility(self._ctx, s)
            visibility.require(draft)  # creators are involved, so the ready-made model allows it (M3 spec §4.2)
            steps.lock_for_rules(self._ctx, s, booking_type.workspace_id, [booking_type.id])
            quotas = lock_booking_quotas(self._ctx.db, s, booking_type.workspace_id, [booking_type.id])
            self._ctx.db.lock_resources(s, list(resources))
            raise_issues(
                [
                    *steps.type_issues(plan, None),
                    *field_issues,
                    *steps.business_issues(s, booking_type.workspace_id, plan, resources),
                ]
            )
            ensure_external_id_free(s, Booking, plan.external_id)
            booking_id = uuid7()
            warnings, usage = steps.check(self._ctx, s, booking_id, booking_type.workspace_id, plan, resources, quotas)
            booking = steps.insert(s, booking_id, plan, usage)
            events.created(
                s,
                "booking",
                booking_out(booking, plan.defs),
                workspace_id=booking.workspace_id,
                facts=pair(None, facts(s, booking_type, [r for r, _ in plan.allocations])),
                overridden=steps.overridden(warnings),
            )
            answer = steps.answer(
                booking,
                plan.defs,
                warnings,
                steps.shown_usage(self._ctx, s, visibility, quotas, usage) if dry_run else None,
                self._ctx.now(),
                steps.working_time(s, booking_type.workspace_id, plan) if dry_run else None,
            )
            return visibility.redacted(answer, plan.defs)

    def update(
        self, id: uuid.UUID, patch: BookingPatch, *, expected_version: int | None = None, dry_run: bool = False
    ) -> BookingWrite:
        """`dry_run`: run every check and save nothing; the answer adds `usage` (M2 spec §8.5). The user must be
        allowed to view the booking, and to view it as it would be saved (M3 spec §4.2); private fields they may not
        see keep their values (§4.3)."""
        asked = AskedGroups(self._ctx, lambda s: counted_people.of_changed_booking(s, id, patch, dry_run=dry_run))
        with self._ctx.write(dry_run=dry_run) as s:
            asked.bring(s)
            booking = get_or_404(s, Booking, id)
            visibility = Visibility(self._ctx, s)
            stored = booking_out(booking)
            visibility.require(stored)
            self._ctx.authorize("booking.update", stored)
            changes = patch.changes()
            issues: list[Issue] = []
            new_type: BookingType | None = None
            if "booking_type_id" in changes:
                # held while it can't become a prototype (M10 spec §3.6)
                new_type = lookup_shared(s, BookingType, changes["booking_type_id"], ("booking_type_id",), issues)
            resources: dict[uuid.UUID, Resource] = {}
            if patch.resources is not None:
                resources = steps.lookup_resources(s, patch.resources, issues)
            raise_issues(issues)

            new_types = [new_type.id] if new_type else []
            taken = steps.lock_for_rules(self._ctx, s, booking.workspace_id, [booking.booking_type_id, *new_types])
            if changes.keys() & {"start", "end"} or patch.resources is not None:
                self._lock_series(s, booking)  # an occurrence's times and resources count its series' (M2 spec §8.3)
            booking, quotas = self.lock_and_reread(s, booking, extra_resources=list(resources), extra_types=new_types)
            if expected_version is not None and booking.version != expected_version:
                raise Stale(f"booking {id} is at version {booking.version}, not {expected_version}")
            ensure_active(booking)
            steps.require_rule_lock(s, taken, [booking.booking_type_id, *new_types])

            booking_type = new_type or booking.booking_type
            type_changed = booking_type.id != booking.booking_type_id
            defs = field_defs(booking_type.field_defs)
            stored_defs = field_defs(booking.booking_type.field_defs)
            as_stored = booking_out(booking, stored_defs)
            known = of_booking(s, booking)
            written, private_issues = visibility.written_fields(
                as_stored, booking.fields, stored_defs, defs, changes.get("fields")
            )
            stored = [(a.resource_id, a.amount) for a in booking.allocations]
            if patch.resources is not None:
                allocations = steps.resolve(patch.resources, booking_type)
            else:
                allocations = [(a.resource_id, a.amount) for a in booking.allocations]
                resources = steps.load_resources(s, [r for r, _ in allocations])
            if written is not None:
                fields, check_fields = written, True
            elif type_changed:
                fields, check_fields = visible_values(defs, booking.fields), True
            else:
                fields, check_fields = booking.fields, False
            types = self._ctx.plugins.field_types
            field_issues: list[Issue] = []
            if check_fields:  # fields whose type is unavailable keep their values (M4 spec §7)
                fields, field_issues = kept_values(defs, types, booking.fields, fields)
            start, end = changes.get("start", booking.start_at), changes.get("end", booking.end_at)
            booked_for = _booked_for(s, booking, changes, stored, allocations)
            steps.guard_guest(self._ctx, s, booked_for, stored=booking.booked_for)
            # Times, resources or amounts: what the check reads (spec §3.3, M2 spec §4.3); and whom it's for, which
            # moves its usage and needs approval again, though it adds no time (M3 spec §2.2).
            moved = (start, end, allocations) != (booking.start_at, booking.end_at, stored)
            changed = moved or type_changed or booked_for != booking.booked_for
            default = updated_status(
                BookingStatus(booking.status),
                Approval(booking_type.approval),
                changed=changed,
                type_changed=type_changed,
            )
            plan = steps.Plan(
                booking_type=booking_type,
                defs=defs,
                start=start,
                end=end,
                allocations=allocations,
                fields=fields,
                check_fields=check_fields,
                description=changes.get("description", booking.description),
                metadata=changes.get("metadata", booking.meta),
                external_id=changes.get("external_id", booking.external_id),
                status=BookingStatus(patch.status) if patch.status is not None else default,
                created_by=booking.created_by,
                booked_for=booked_for,
                types=types,
                override_rules=patch.override_rules,
                tentative=changes.get("tentative", booking.tentative),
                unseen=visibility.unseen_fields(as_stored, stored_defs, defs) if check_fields else frozenset(),
            )
            if patch.status is None and _stays_confirmed_while_out(self._ctx, booking, plan, default):
                plan.status = BookingStatus.CONFIRMED
            _refuse_while_out(booking, plan, start, end, allocations, stored, type_changed, self._ctx.now())
            draft = plan.draft().model_copy(update={"workspace_id": booking.workspace_id})
            self._ctx.authorize("booking.update", draft)
            if approve_needed(default, plan.status):
                steps.authorize_confirm(self._ctx, draft, plan.booking_type)
            if plan.override_rules:
                self._ctx.authorize("booking.override", draft)
            visibility.require(draft)
            visibility.require_still_hidden(as_stored, stored_defs, draft)
            # Amounts the update keeps aren't compared with the capacity again: lowering a capacity doesn't reject
            # existing bookings (spec §3.6), so it mustn't block editing them either.
            issues = [
                *steps.type_issues(plan, (booking.booking_type_id, booking.tentative)),
                *private_issues,
                *field_issues,
                *steps.business_issues(
                    s,
                    booking.workspace_id,
                    plan,
                    resources,
                    kept=set(stored),
                    held=() if type_changed else {r for r, _ in stored},  # M10 spec §3.6
                ),
            ]
            if booking_type.workspace_id != booking.workspace_id:
                issues.insert(0, Issue("booking.type_other_workspace", ("booking_type_id",)))
            if moved and booking.series_id is not None and plan.status in ACTIVE_STATUSES:
                # Its series' occurrences together, after the change: a series' change checks each again.
                length, covered = steps.series_coverage(s, booking.series_id, but=[booking.id])
                length += end - start
                covered += steps.coverage(start, end, len({r for r, _ in allocations}))
                path = ("resources",) if patch.resources is not None else ("end",)
                issues += steps.together_issues(length, covered, ("end",), path)
            raise_issues(issues)
            if plan.external_id != booking.external_id:
                ensure_external_id_free(s, Booking, plan.external_id, booking.id)
            # The check runs when the update changes times, resources, amounts, type or whom it's for (spec §3.3, M2
            # spec §4.3, M3 spec §2.2), and then the usage is written again (M2 spec §6.2).
            warnings: list[WarningOut] = []
            usage: Usage | None = None
            if changed:
                warnings, usage = steps.check(
                    self._ctx, s, booking.id, booking.workspace_id, plan, resources, quotas, booking
                )
            steps.apply(s, booking, plan, self._ctx.user.id)
            if usage is not None:
                write_usage(s, booking.id, usage)
            events.updated(
                s,
                "booking",
                as_stored,
                booking_out(booking, defs),
                workspace_id=booking.workspace_id,
                facts=pair(known, facts(s, booking_type, [r for r, _ in allocations])),
                overridden=steps.overridden(warnings),
            )
            if not dry_run:
                return visibility.redacted(steps.answer(booking, defs, warnings, None, self._ctx.now()), defs)
            answer = steps.answer(
                booking,
                defs,
                warnings,
                steps.shown_usage(
                    self._ctx, s, visibility, quotas, stored_usage(s, booking.id) if usage is None else usage
                ),
                self._ctx.now(),
                steps.working_time(s, booking.workspace_id, plan),
            )
            return visibility.redacted(answer, defs)

    def delete(self, id: uuid.UUID, *, expected_version: int | None = None) -> None:
        """Deleting takes the booking's history and quota usage with it (M2 spec §5.3); an occurrence joins its
        series' `excluded` (§7.4)."""
        with self._ctx.write() as s:
            booking = get_or_404(s, Booking, id)
            stored = booking_out(booking)
            Visibility(self._ctx, s).require(stored)
            self._ctx.authorize("booking.delete", stored)
            self._lock_series(s, booking)
            booking, _ = self.lock_and_reread(s, booking)
            if expected_version is not None and booking.version != expected_version:
                raise Stale(f"booking {id} is at version {booking.version}, not {expected_version}")
            ensure_not_out(booking)  # return it first (M8 spec §5.1)
            known = pair(of_booking(s, booking), None)
            events.deleted(s, "booking", booking_out(booking), workspace_id=booking.workspace_id, facts=known)
            exclude_occurrence(s, booking)
            drop_usage(s, booking.id)
            drop_history(s, [booking.id])
            s.delete(booking)

    # --- statuses (M2 spec §5.2, §5.3) --------------------------------------------------------------------------

    def approve(self, id: uuid.UUID, comment: str | None = None, *, expected_version: int | None = None) -> BookingOut:
        """`requested` → `confirmed` (`booking.approve`). Runs no check: the request already counted."""
        return self._act(id, StatusAction.APPROVE, comment, expected_version)

    def decline(self, id: uuid.UUID, comment: str | None = None, *, expected_version: int | None = None) -> BookingOut:
        """`requested` → `declined` (`booking.approve`): the booking stops counting."""
        return self._act(id, StatusAction.DECLINE, comment, expected_version)

    def cancel(self, id: uuid.UUID, comment: str | None = None, *, expected_version: int | None = None) -> BookingOut:
        """`requested` or `confirmed` → `cancelled` (`booking.cancel`): the booking stops counting; an occurrence
        joins its series' `excluded` (M2 spec §7.4)."""
        return self._act(id, StatusAction.CANCEL, comment, expected_version)

    def _act(
        self, id: uuid.UUID, action: StatusAction, comment: str | None, expected_version: int | None
    ) -> BookingOut:
        self._ctx.prepare_stages()  # whom a substitute stands in for, before the read (decision 20)
        with self._ctx.write() as s:
            booking = get_or_404(s, Booking, id)
            visibility = Visibility(self._ctx, s)
            stored = booking_out(booking)
            visibility.require_may(PERMISSIONS[action], stored)  # as notices check their recipients (M7 spec §2.4)
            if action is StatusAction.CANCEL:
                self._lock_series(s, booking)
            # Approving keeps what the booking uses; declining and cancelling drop it, under its quotas' locks.
            closing = TARGETS[action] not in ACTIVE_STATUSES
            booking, _ = self.lock_and_reread(s, booking, lock_quotas=closing, lock_resources=False)
            if expected_version is not None and booking.version != expected_version:
                raise Stale(f"booking {id} is at version {booking.version}, not {expected_version}")
            if action is not StatusAction.APPROVE:
                ensure_not_out(booking)  # a loan that's out isn't cancelled or declined (M8 spec §5.1)
            target, stage, at = stage_step(booking, action)
            defs = field_defs(booking.booking_type.field_defs)
            before = booking_out(booking, defs)
            moved = (before.approval_stage, before.version) != (stored.approval_stage, stored.version)
            if moved and not visibility.may(PERMISSIONS[action], before):
                raise stale_stage(booking)  # it changed while this one waited for the lock (decision 18)
            result = {"status": target.value, "approval_stage": stage, "version": booking.version + 1}
            visibility.require(before.model_copy(update=result))  # before saving (M3 spec §4.2)
            booking.status = target.value
            booking.approval_stage = stage
            booking.version += 1
            acting = action is not StatusAction.CANCEL  # a substitute approves and declines (M8 spec §3.3)
            for_user = stages.on_behalf_of(self._ctx, s, before) if acting else None
            record_status(s, booking.id, target, self._ctx.user.id, comment, stage=at, on_behalf_of=for_user)
            if target not in ACTIVE_STATUSES:
                drop_usage(s, booking.id)
            s.flush()
            after = booking_out(booking, defs)
            known = of_booking(s, booking)
            events.acted(
                s,
                "booking",
                "stage_approved" if target is BookingStatus.REQUESTED else DONE[action],
                before,
                after,
                workspace_id=booking.workspace_id,
                facts=pair(known, known, on_behalf_of=for_user),
                comment=comment,
            )
            if target is BookingStatus.CANCELLED:
                exclude_occurrence(s, booking)  # the series' event follows the booking's
                s.flush()
            return visibility.redacted(booking_out(booking, defs, now=self._ctx.now()), defs)  # `overdue` as read

    def history(
        self, id: uuid.UUID, *, limit: int = 100, cursor: str | None = None, include: Collection[str] = ()
    ) -> HistoryPage:
        """Every status the booking has had, oldest first (`workspace.view`, then `booking.view`). Comments show only
        to users involved in the booking and to users allowed `booking.approve` on it (M3 spec §4.4). So does who
        acted (`user_id`, `on_behalf_of`), to them, to users allowed `booking.view_private` on it and to who acted,
        unless it's the booking's creator or the person it's for, whom the booking names anyway: an approver can tell
        what a private field holds, such as a person's manager (M10 spec §3.5); others see the step without who. With
        `users` in `include`, the names of the people who acted and of those a substitute acted for, as shown
        (decision 28)."""
        self._ctx.prepare_stages()  # whom a substitute stands in for, before the read (decision 20)
        with self._ctx.read() as s:
            booking = get_or_404(s, Booking, id)
            workspace = get_or_404(s, Workspace, booking.workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            shown = booking_out(booking)
            visibility = Visibility(self._ctx, s)
            visibility.require(shown)
            show = visibility.comments(shown)
            # A handover's notes show to handlers too, so one reads what another wrote.
            handler = show or visibility.may("booking.handover", shown)
            actors = show or visibility.may("booking.view_private", shown)
            me = self._ctx.user.id
            named = {shown.created_by, shown.booked_for} - {None}

            def entry(change: BookingStatusChange) -> StatusChangeOut:
                out = status_change_out(change, show_comment=handler if change.handover is not None else show)
                if actors or me in (out.user_id, out.on_behalf_of):  # one's own step shows whole
                    return out
                return out.model_copy(
                    update={"user_id": out.user_id if out.user_id in named else None, "on_behalf_of": None}
                )

            base = select(BookingStatusChange).where(BookingStatusChange.booking_id == id)
            page = paginate(s, base, BookingStatusChange, limit=limit, cursor=cursor, convert=entry)
        result = HistoryPage(items=page.items, next_cursor=page.next_cursor)
        if "users" in include:  # after the read has given its connection back, as the list does
            people = (id for change in result.items for id in (change.user_id, change.on_behalf_of))
            result = result.model_copy(update={"users": name_users(self._ctx.hooks, self._ctx.tenant_id, people)})
        return result

    # --- steps --------------------------------------------------------------------------------------------------

    def _lock_series(self, s: OSSession, booking: Booking) -> None:
        """Cancelling or deleting an occurrence changes its series' `excluded` (M2 spec §7.4), so it locks the series'
        row before the booking's, as series writes do (§8.3). A booking never moves to another series, so the one
        read before the lock is the one to lock."""
        if booking.series_id is not None:
            self._ctx.db.lock_series(s, booking.series_id)

    def lock_and_reread(
        self,
        s: OSSession,
        booking: Booking,
        extra_resources: Sequence[uuid.UUID] = (),
        *,
        extra_types: Sequence[uuid.UUID] = (),
        lock_quotas: bool = True,
        lock_resources: bool = True,
    ) -> tuple[Booking, list[Quota]]:
        """Lock the booking's row and read it again, then the quotas of its type and of `extra_types` (and those it
        has usage in), then its resources and `extra_resources` (spec §3.5, M2 spec §8.3). Returns the booking and the
        locked quotas.

        The row comes first: while it's locked, no one else can change the booking, so the quotas and resources
        locked next are the ones the check reads, even if another request moved the booking since it was first read.
        A status action runs no check, so it locks no resources.
        """
        id = booking.id
        self._ctx.db.lock_booking(s, id)
        s.expire(booking)
        fresh = s.get(Booking, id, populate_existing=True)
        if fresh is None:
            raise NotFound(f"Booking {id} not found")
        quotas = (
            lock_booking_quotas(self._ctx.db, s, fresh.workspace_id, [fresh.booking_type_id, *extra_types], [fresh.id])
            if lock_quotas
            else []
        )
        if lock_resources:
            self._ctx.db.lock_resources(s, [a.resource_id for a in fresh.allocations] + list(extra_resources))
        return fresh, quotas

    # `list` comes last: as a class attribute it would shadow the builtin in the signatures above.
    def list(
        self,
        workspace_id: uuid.UUID | None = None,
        *,
        start: datetime | None = None,
        end: datetime | None = None,
        external_id: str | None = None,
        statuses: Sequence[str] | None = None,
        series_id: uuid.UUID | None = None,
        mine: bool = False,
        approvable: bool = False,
        overdue: bool = False,
        resource_id: uuid.UUID | None = None,
        limit: int = 100,
        cursor: str | None = None,
        include: Collection[str] = (),
    ) -> BookingPage:
        """A workspace's bookings overlapping `[start, end)`, with `external_id`, with one of `statuses` (M2 spec
        §5.4), or of the series `series_id` (§7.5): at least one of the four; together they all apply. Every status
        comes back unless `statuses` says. `include` adds, for the page's bookings, `allowed` (what the user may do
        with each, as the timeline says) and `users` (the names of their people) (M5 spec §12.4, §12.5).

        Across workspaces (M7 spec §3.5): `mine` keeps the user's own bookings (made by them, for them, or on their
        row), `approvable` the requested ones they may approve, as the approve endpoint decides. Without
        `workspace_id`, one of them is needed, and the list searches every workspace the user may view (`mine`) or
        approve in (`approvable`); `mine` alone then needs a window or `statuses`. `overdue` keeps the bookings checked
        out, not returned and past their end, across all dates (M8 spec §5.1). `resource_id` keeps the bookings of
        the resource, and is a scope of its own: without `workspace_id`, every workspace the user may view (a
        resource's page, M8 spec §10). Each booking is as the user may see it."""
        check_filters(external_id=external_id)
        require_scope(workspace_id, mine=mine, approvable=approvable, resource_id=resource_id)
        known = {status.value for status in BookingStatus}
        if statuses is not None and any(status not in known for status in statuses):
            raise ValidationFailed([Issue("value.invalid", ("status",), {"allowed": sorted(known)})])
        windowless = external_id is not None or bool(statuses) or series_id is not None or approvable or overdue
        if not windowless and start is None and end is None:
            reason = "window_or_external_id" if workspace_id is not None else "window_or_status"
            raise ValidationFailed([Issue("value.invalid", ("from",), {"reason": reason})])
        self._ctx.prepare_stages()  # whom a substitute stands in for, before the read (decision 20)
        with self._ctx.read() as s:
            action = "workspace.approve" if approvable else "workspace.view"
            if workspace_id is not None:
                workspace = workspace_out(get_or_404(s, Workspace, workspace_id))
                self._ctx.authorize("workspace.view", workspace)
                scope = Searched([workspace_id] if self._ctx.allowed(action, workspace) else [])
            else:
                scope = searched(self._ctx, s, "workspace.view", action)
            base = select(Booking)
            if (clause := scope.where(Booking)) is not None:
                base = base.where(clause)
            if external_id is not None:
                base = base.where(Booking.external_id == external_id)
            if statuses:
                base = base.where(Booking.status.in_(list(statuses)))
            if series_id is not None:
                base = base.where(Booking.series_id == series_id)
            if resource_id is not None:
                booked = select(BookingResource.booking_id).where(BookingResource.resource_id == resource_id)
                base = base.where(Booking.id.in_(booked))
            if mine:
                base = base.where(mine_clause(s, Booking, self._ctx.user.id))
            if approvable:
                base = base.where(Booking.status == BookingStatus.REQUESTED.value)
            now = self._ctx.now()
            if overdue:  # out, not returned, past its end (M8 spec §5.1)
                base = base.where(
                    Booking.checked_out_at.is_not(None), Booking.returned_at.is_(None), Booking.end_at <= now
                )
            if not windowless or start is not None or end is not None:
                start, end = check_window(start, end)
                base = base.where(Booking.start_at < end, Booking.end_at > start)
            types = select(BookingType)
            if (clause := scope.where(BookingType)) is not None:
                types = types.where(clause)
            kinds = {t.id: t for t in s.scalars(types)}  # kept, or each page's bookings read their types one by one
            defs = {id: field_defs(t.field_defs) for id, t in kinds.items()}
            visibility = Visibility(self._ctx, s)

            def may_approve(booking: BookingOut) -> bool:
                """As the approve endpoint asks: they may see it and approve it, and still see it confirmed."""
                confirmed = {"status": BookingStatus.CONFIRMED.value, "version": booking.version + 1}
                return visibility.may("booking.approve", booking) and visibility.booking(
                    booking.model_copy(update=confirmed)
                )

            page = paginate(
                s,
                base,
                Booking,
                limit=limit,
                cursor=cursor,
                convert=lambda b: booking_out(b, defs[b.booking_type_id], now=now),
                keep=may_approve if approvable else visibility.booking,
                prime=visibility.prime_rows,
            )
            items = [visibility.redacted(b, defs[b.booking_type_id]) for b in page.items]
            allowed = None
            if "allowed" in include:

                def sees_private(booking: BookingOut) -> bool:
                    """As the timeline asks: the type has private fields and the user may see them."""
                    found = defs[booking.booking_type_id]
                    return any(d.private for d in found) and visibility.booking_fields(booking, found)

                allowed = {b.id: booking_actions(self._ctx, b, view_private=sees_private(b)) for b in page.items}
            result = BookingPage(items=items, next_cursor=page.next_cursor, allowed=allowed)
        if "users" in include:  # after the read has given its connection back
            people = (id for b in result.items for id in (b.created_by, b.booked_for, b.checked_out_by, b.returned_by))
            result = result.model_copy(update={"users": name_users(self._ctx.hooks, self._ctx.tenant_id, people)})
        return result


def _stays_confirmed_while_out(ctx: Context, booking: Booking, plan: steps.Plan, default: BookingStatus) -> bool:
    """Whether a change to a checked-out, confirmed booking that would make it a request again keeps it confirmed:
    when its writer may confirm it at once, as an approver may. Otherwise
    `_refuse_while_out` refuses it with reason `needs_approval`."""
    if not is_out(booking) or booking.status != BookingStatus.CONFIRMED.value:
        return False
    if default is not BookingStatus.REQUESTED:
        return False
    confirmed = plan.draft().model_copy(
        update={"workspace_id": booking.workspace_id, "status": BookingStatus.CONFIRMED.value}
    )
    try:
        steps.authorize_confirm(ctx, confirmed, plan.booking_type)
    except Forbidden:
        return False
    return True


def _refuse_while_out(
    booking: Booking,
    plan: steps.Plan,
    start: datetime,
    end: datetime,
    allocations: Sequence[tuple[uuid.UUID, object]],
    stored: Sequence[tuple[uuid.UUID, object]],
    type_changed: bool,
    now: datetime,
) -> None:
    """A checked-out booking (M8 spec §5.1) keeps its start, resources and amounts (in any
    order), type, person and status, and its end moves only later: 409 `booking.checked_out`. A change that would
    make it a request again is refused too (reason `needs_approval`): a loan that's out can't wait for a decision."""
    if not is_out(booking):
        return
    if (
        start != booking.start_at
        or end < booking.end_at
        or sorted(allocations, key=_resource_key) != sorted(stored, key=_resource_key)
        or type_changed
        or plan.booked_for != booking.booked_for
        or plan.status.value not in (booking.status, BookingStatus.REQUESTED.value)
    ):
        raise checked_out(booking)
    if plan.status.value != booking.status:
        raise checked_out(booking, "needs_approval")
    if end > booking.end_at and end > now:
        # Extended into the future: announced again if it runs late again; to a time already
        # past, it's still the overdue loan its people were told of.
        booking.overdue_at = None


def _resource_key(allocation: tuple[uuid.UUID, object]) -> str:
    return str(allocation[0])


def _booked_for(
    s: OSSession,
    booking: Booking,
    changes: Mapping[str, Any],
    stored: Sequence[tuple[uuid.UUID, object]],
    allocations: Sequence[tuple[uuid.UUID, object]],
) -> str | None:
    """`booked_for` after an update (M3 spec §2.2): the sent one; else, when the resources change, it follows the
    row."""
    if "booked_for" in changes:
        return changes["booked_for"]
    before, after = [r for r, _ in stored], [r for r, _ in allocations]
    if before == after:
        return booking.booked_for
    users = access.users_of(s, [*before, *after])
    return access.followed_booked_for(booking.booked_for, before, after, users)
