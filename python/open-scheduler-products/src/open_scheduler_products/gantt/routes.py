"""Gantt plans' routes under `/v1/plugins/products/gantt` (M12 spec §4.3): the product as the caller sees it, the plans,
and each plan's members. Every route of one plan gets it through `plan_check` (`access.py`) and nowhere else."""

import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Path, Query, Response
from pydantic import AfterValidator, BaseModel

from open_scheduler.api.routing import IfMatch, expected_version, set_etag
from open_scheduler.plugins import Session

from ..planning.access import week_start
from .access import gantt_context, may_make
from .changes import ChangeOut, change_settings, change_tasks
from .entries import MAX_ENTRIES, GanttHistoryPage, list_history
from .history import Revision, TakeBackIn, TakenBackOut, changes_since, undo
from .inputs import storable
from .members import (
    PlanCandidatesOut,
    PlanMemberChangeOut,
    PlanMemberIn,
    PlanMembersOut,
    candidates,
    list_members,
    put_member,
    remove_member,
)
from .ops import ChangeIn
from .plans import (
    MAX_PAGE,
    PlanCopyIn,
    PlanIn,
    PlanOut,
    PlanPage,
    PlanPatch,
    add_plan,
    change_plan,
    copy_plan,
    delete_plan,
    list_plans,
)
from .settings import SettingsLossOut, SettingsPatch
from .template_rows import (
    Language,
    PlanTemplateIn,
    PlanTemplateOut,
    PlanTemplatePatch,
    PlanTemplatesOut,
    change_template,
    delete_template,
    list_templates,
    save_template,
)
from .views import (
    PlanViewIn,
    PlanViewOut,
    PlanViewPatch,
    PlanViewsOut,
    add_view,
    change_view,
    delete_view,
    list_views,
)
from .whole import PlanDetailOut, get_plan

__all__ = ["GanttOut", "gantt_routes"]

Search = Annotated[str | None, Query(max_length=200), AfterValidator(lambda q: storable(q) if q else q)]
Size = Annotated[int, Query(ge=1, le=MAX_PAGE)]
# `:path` in the routes: some identity providers' ids are addresses, with slashes.
Account = Annotated[str, Path(min_length=1, max_length=255), AfterValidator(storable)]


class GanttCan(BaseModel):
    """What the caller may do, a hint for what a UI shows; each request decides. `make`: new plans."""

    make: bool


class GanttOut(BaseModel):
    """Gantt plans as the caller sees them: the workspace whose live stream tells of changes, what they may do, their
    own account's id, the organization's time zone and its `today`, and the first day of its weeks (1 Monday … 7
    Sunday)."""

    workspace_id: uuid.UUID
    can: GanttCan
    user_id: str
    time_zone: str
    today: date
    week_start: int


def gantt_routes(found: APIRouter) -> None:
    @found.get("/gantt")
    def get_gantt(session: Session) -> GanttOut:
        """Gantt plans for anyone who has them (403 otherwise); 409 `products.gantt_missing` where they aren't
        added."""
        with session.read():
            context = gantt_context(session)
            return GanttOut(
                workspace_id=context.workspace_id,
                can=GanttCan(make=may_make(session, context)),
                user_id=session.user.id,
                time_zone=context.workspace.time_zone,
                today=context.today,
                week_start=week_start(session),
            )

    @found.get("/gantt/plans")
    def get_gantt_plans(
        session: Session,
        archived: Annotated[bool, Query(description="The archived plans, instead of the others.")] = False,
        q: Search = None,
        cursor: Annotated[str | None, Query(description="`next_cursor` of the previous page.")] = None,
        limit: Size = 100,
    ) -> PlanPage:
        """The plans the caller may see (M12 spec §5.2), by name; `q` searches the names. Restricted plans they aren't
        in are left out without a word."""
        return list_plans(session, archived=archived, q=q, cursor=cursor, limit=limit)

    @found.post("/gantt/plans", status_code=201)
    def post_gantt_plan(session: Session, body: PlanIn, response: Response) -> PlanOut:
        """Make a plan, empty or from a `template`; for the product's planners and admins (403 otherwise). The caller
        becomes its owner and its manager."""
        made = add_plan(session, body)
        set_etag(response, made.version)
        return made

    @found.get("/gantt/plans/{plan_id}")
    def get_gantt_plan(session: Session, plan_id: uuid.UUID, response: Response) -> PlanDetailOut:
        """One plan with all its tasks, links and marked periods. 404 `products.not_a_gantt_plan` for one that isn't
        there, and the same for one the caller may not see."""
        plan = get_plan(session, plan_id)
        set_etag(response, plan.version)
        return plan

    @found.patch("/gantt/plans/{plan_id}")
    def patch_gantt_plan(
        session: Session, plan_id: uuid.UUID, body: PlanPatch, response: Response, if_match: IfMatch = None
    ) -> PlanOut:
        """Change what a plan says of itself, as one of its managers (403 `products.gantt_not_allowed` for its editors
        and viewers). With `If-Match`, 412 `products.gantt_plan_stale` when somebody changed it since."""
        plan = change_plan(session, plan_id, body, expected=expected_version(if_match))
        set_etag(response, plan.version)
        return plan

    @found.delete("/gantt/plans/{plan_id}", status_code=204)
    def delete_gantt_plan(session: Session, plan_id: uuid.UUID) -> Response:
        """Delete a plan with its tasks, links, members, views and history, as one of its managers. It can't be taken
        back."""
        delete_plan(session, plan_id)
        return Response(status_code=204)

    @found.patch("/gantt/plans/{plan_id}/settings")
    def patch_gantt_settings(
        session: Session,
        plan_id: uuid.UUID,
        body: SettingsPatch,
        dry_run: Annotated[bool, Query(description="Save nothing; answer what would be lost.")] = False,
    ) -> ChangeOut | SettingsLossOut:
        """Change a plan's own fields, their totals, its statuses and its wording, as one of its managers (403
        `products.gantt_not_allowed` for its editors and viewers; M12 spec §3.7). It's a change as any other: with one
        revision, one entry in the history and one undo. Nothing different is no change. Its answer always has the
        `settings`.

        A field that goes takes its values and its total along, and one with another type or other options the values
        that don't fit it any more. A status that goes needs another in `replace_statuses` while tasks have it: 409
        `products.gantt_status_used` (`params`: `key`, `name`, `count`). `dry_run=true` saves nothing and answers how
        many tasks it is about, so that a page can ask first.

        With `revision`, 412 `products.gantt_plan_stale` when somebody changed the settings since; changes of the tasks
        don't count. 409 `products.gantt_archived`; 422 names what can't be, `products.gantt_status_needed` for
        statuses without one of the category `todo` or `done`, and `products.gantt_settings_full` (`params`: `max`)
        for settings of more than 100,000 characters in all, as the JSON they are kept as."""
        return change_settings(session, plan_id, body, dry_run=dry_run)

    @found.post("/gantt/plans/{plan_id}/changes")
    def post_gantt_change(session: Session, plan_id: uuid.UUID, body: ChangeIn) -> ChangeOut:
        """Change a plan's tasks, links, marked periods and dates, as one of its editors or managers: every operation or
        none, then every date anew (M12 spec §4.3). 409 `products.gantt_task_changed` when somebody changed one of the
        tasks since (`params.tasks`: as they are now). Send the plan's `revision` as you saw it, and deleting a group is
        refused the same way when somebody else added, changed or put a task into it since, or when the history doesn't
        reach back that far; your own changes never stand in the way. Further 409: `products.gantt_id_taken`,
        `products.gantt_change_reused`, `products.gantt_archived`; 422 names each operation at fault at
        `operations.<n>.<field>`."""
        return change_tasks(session, plan_id, body)

    @found.get("/gantt/plans/{plan_id}/changes")
    def get_gantt_changes(
        session: Session, plan_id: uuid.UUID, since: Annotated[Revision, Query(description="The client's revision.")]
    ) -> ChangeOut:
        """What changed after the revision `since`, for anyone who sees the plan: every task, link and marked period
        that is different, as it is now, and the ids of those that are gone; nothing for the plan's present revision.
        Put it in as a change's answer, whatever lies between. 410 `products.gantt_changes_gone` when the history
        doesn't reach back so far, or too much changed: load the plan anew. 422 for a revision the plan doesn't have
        yet."""
        return changes_since(session, plan_id, since)

    @found.get("/gantt/plans/{plan_id}/history")
    def get_gantt_history(
        session: Session,
        plan_id: uuid.UUID,
        task: Annotated[uuid.UUID | None, Query(description="Only what happened to this task and its links.")] = None,
        cursor: Annotated[str | None, Query(description="`next_cursor` of the previous page.")] = None,
        limit: Annotated[int, Query(ge=1, le=MAX_ENTRIES)] = 50,
    ) -> GanttHistoryPage:
        """Who changed what in a plan and when, the newest first, for anyone who sees it (M12 spec §4.6). Kept for 180
        days, and at least the last 200 changes."""
        return list_history(session, plan_id, task=task, cursor=cursor, limit=limit)

    @found.post("/gantt/plans/{plan_id}/undo")
    def post_gantt_undo(session: Session, plan_id: uuid.UUID, body: TakeBackIn) -> TakenBackOut:
        """Take back the caller's own last change that isn't undone, as one of the plan's editors or managers; others'
        changes after it stay. 409 `products.gantt_nothing_to_undo`; `products.gantt_undo_changed` when somebody else
        changed one of the same values since, `products.gantt_undo_plan_changed` for the plan's dates,
        `products.gantt_undo_settings_changed` for its settings, `products.gantt_undo_parent_gone` when a task's group
        is gone (`params`: `name`, `person`, `who`); 422 with an empty `path` when the plan can't be so any more, such
        as for a circle of links. A change of the settings is for the plan's managers to take back: for somebody who
        isn't one any more the one before it comes next.

        The 409 (`params.change`) and the 422 (each error's `params.change`) name the change that can't be taken back:
        send it as `skip` to leave it out from now on and take the one before. `skip` of a change that isn't the next
        one: 409 `products.gantt_nothing_to_undo`, and nothing changes."""
        return undo(session, plan_id, body.id, "undo", body.skip)

    @found.post("/gantt/plans/{plan_id}/redo")
    def post_gantt_redo(session: Session, plan_id: uuid.UUID, body: TakeBackIn) -> TakenBackOut:
        """Make the change again that the caller undid last. 409 `products.gantt_nothing_to_redo` once they changed
        something else after it; the rest as for an undo, `skip` too."""
        return undo(session, plan_id, body.id, "redo", body.skip)

    @found.get("/gantt/plans/{plan_id}/members")
    def get_gantt_members(session: Session, plan_id: uuid.UUID) -> PlanMembersOut:
        """Who is listed in a plan, for its managers."""
        return list_members(session, plan_id)

    @found.put("/gantt/plans/{plan_id}/members/{user_id:path}")
    def put_gantt_member(
        session: Session, plan_id: uuid.UUID, user_id: Account, body: PlanMemberIn
    ) -> PlanMemberChangeOut:
        """Add somebody to a plan, or change their role, as one of its managers. 422 `products.gantt_no_candidate` for
        an account nobody in People has, `products.gantt_no_access` for a person who can't open Gantt plans; 409
        `products.gantt_last_manager`, `products.gantt_owner_stays`. `own_role` is the caller's own afterwards."""
        return put_member(session, plan_id, user_id, body)

    @found.delete("/gantt/plans/{plan_id}/members/{user_id:path}")
    def delete_gantt_member(session: Session, plan_id: uuid.UUID, user_id: Account) -> PlanMemberChangeOut:
        """Take somebody off a plan's list, as one of its managers: 404 `products.not_a_gantt_member` for one who isn't
        on it; 409 `products.gantt_last_manager`, `products.gantt_owner_stays`. Everyone still sees an open plan."""
        return remove_member(session, plan_id, user_id)

    @found.get("/gantt/plans/{plan_id}/people")
    def get_gantt_candidates(
        session: Session, plan_id: uuid.UUID, q: Search = None, limit: Size = 100
    ) -> PlanCandidatesOut:
        """Whom a plan's managers may add: the people in People who have an account, can open Gantt plans and aren't
        listed yet; `q` searches their names."""
        return candidates(session, plan_id, q=q, limit=limit)

    @found.get("/gantt/plans/{plan_id}/views")
    def get_gantt_views(session: Session, plan_id: uuid.UUID) -> PlanViewsOut:
        """A plan's saved views that the caller may use: the shared ones, for anyone who sees the plan, and their own.
        Somebody else's personal views aren't among them, not for the plan's managers either. What a view says of a
        field that the plan doesn't have any more is left out."""
        return list_views(session, plan_id)

    @found.post("/gantt/plans/{plan_id}/views", status_code=201)
    def post_gantt_view(session: Session, plan_id: uuid.UUID, body: PlanViewIn) -> PlanViewOut:
        """Save a view: a personal one as anyone who sees the plan, a shared one as one of its editors or managers (403
        `products.gantt_not_allowed`). It's no change of the plan: there's nothing to undo, and its `revision` stays.
        409 `products.gantt_view_name_taken` (`params.name`), `products.gantt_too_many_views` (`params.max`) and, for a
        shared one, `products.gantt_archived`."""
        return add_view(session, plan_id, body)

    @found.patch("/gantt/views/{view_id}")
    def patch_gantt_view(session: Session, view_id: uuid.UUID, body: PlanViewPatch) -> PlanViewOut:
        """Change the caller's own view, also in an archived plan, or a shared one as one of the plan's editors or
        managers. They can share their own, but not take a shared one back: 409 `products.gantt_view_stays_shared`.
        404 `products.not_a_gantt_view` for a view that isn't there, for somebody else's personal one and for one of a
        plan that the caller can't see. Else as for a new one."""
        return change_view(session, view_id, body)

    @found.delete("/gantt/views/{view_id}", status_code=204)
    def delete_gantt_view(session: Session, view_id: uuid.UUID) -> Response:
        """Delete a view, as whoever may change it. It can't be taken back."""
        delete_view(session, view_id)
        return Response(status_code=204)

    @found.get("/gantt/plan-templates")
    def get_gantt_templates(
        session: Session,
        workspace_id: Annotated[uuid.UUID, Query(description="Whose templates: `workspace_id` of `GET /gantt`.")],
        language: Annotated[
            Language | None, Query(description="Of the product's own; the organization's unless given.")
        ] = None,
    ) -> PlanTemplatesOut:
        """What a new plan can start from (M12 spec §4.5): the product's own templates, then the organization's. For
        the product's planners and admins (403 otherwise)."""
        return list_templates(session, workspace_id, language)

    @found.post("/gantt/plans/{plan_id}/template", status_code=201)
    def post_gantt_template(session: Session, plan_id: uuid.UUID, body: PlanTemplateIn) -> PlanTemplateOut:
        """Save a plan as a template, as one of its managers who may make plans: its tasks, links, periods, settings and
        shared views, with every date as the distance from the plan's start. What was done isn't in it, nor who was in
        the plan. 409 `products.gantt_template_name_taken`, `products.gantt_too_many_templates`."""
        return save_template(session, plan_id, body)

    @found.patch("/gantt/plan-templates/{template_id}")
    def patch_gantt_template(session: Session, template_id: uuid.UUID, body: PlanTemplatePatch) -> PlanTemplateOut:
        """Rename one of the organization's templates, or describe it anew; for the product's planners and admins. 404
        `products.not_a_gantt_template`."""
        return change_template(session, template_id, body)

    @found.delete("/gantt/plan-templates/{template_id}", status_code=204)
    def delete_gantt_template(session: Session, template_id: uuid.UUID) -> None:
        """Delete one of the organization's templates; the plans made from it stay."""
        delete_template(session, template_id)

    @found.post("/gantt/plans/{plan_id}/copy", status_code=201)
    def post_gantt_copy(session: Session, plan_id: uuid.UUID, body: PlanCopyIn, response: Response) -> PlanOut:
        """Copy a plan that the caller sees, with its notes and its shared views; for the product's planners and
        admins. In the copy nothing is done yet, and only the caller is in it. It is as open or restricted as the
        plan."""
        made = copy_plan(session, plan_id, body)
        set_etag(response, made.version)
        return made
