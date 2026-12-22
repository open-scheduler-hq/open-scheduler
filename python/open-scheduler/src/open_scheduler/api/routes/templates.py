"""Workspace templates (M4 spec §13.4): the packs' templates, for any signed-in user; applying one; exporting a
workspace as one."""

import uuid
from typing import Annotated, Any

from fastapi import Query, Response

from ...schemas import (
    LOCALE_PATTERN,
    TemplateAppliedOut,
    TemplateApplyIn,
    TemplateDescriptionIn,
    TemplateDescriptionOut,
    TemplateName,
    TemplateSummaryOut,
)
from ...templates.document import TEXT_LOCALE_PATTERN
from ..routing import Session, make_router, problems

__all__ = ["templates"]

templates = make_router("templates")

_DRY_RUN: dict[int | str, dict[str, Any]] = {
    200: {"description": "A dry run: what applying would make, and nothing kept.", "model": TemplateAppliedOut}
}


@templates.get("/templates", responses=problems())
def list_templates(
    s: Session,
    locale: Annotated[
        str,
        Query(
            min_length=2,
            max_length=35,
            pattern=LOCALE_PATTERN,
            description="The language of the templates' names, descriptions and parameters, like `de` or `de-AT`; "
            "a text without it comes in English, or else in the first language its template gives.",
        ),
    ] = "en",
) -> list[TemplateSummaryOut]:
    """The active plugins' templates, by id, for any signed-in user: every tenant sees the same ones."""
    return s.templates.list(locale)


@templates.get("/templates/{template_id}", responses=problems())
def get_template(s: Session, template_id: TemplateName) -> dict[str, Any]:
    """A template as its pack gives it, in the template format: its texts in every language it has, its `$ref`,
    `$param` and `$relative` substitutions as they are."""
    return s.templates.get(template_id)


@templates.post("/templates/describe", responses=problems(415))
def describe_template(s: Session, body: TemplateDescriptionIn) -> TemplateDescriptionOut:
    """A template's name, description and parameters in `locale`, and its `preview` with `parameters`: what a UI shows
    before applying a template, a pack's (`template`: its id), for any signed-in user, or a whole document, for one who
    may apply it (`tenant.admin`, else 403 before the document is read). The
    document is checked as applying checks it (422 with paths into `template`); the parameters are checked as values
    (422 at `parameters.<key>` for an unknown key or an invalid value; a required one may be missing). Nothing is read
    from or written to the tenant."""
    return s.templates.describe(body)


@templates.post("/templates/apply", status_code=201, responses={**problems(409, 415), **_DRY_RUN})
def apply_template(s: Session, body: TemplateApplyIn, response: Response) -> TemplateAppliedOut:
    """Make a workspace from a template, a pack's (`template`: its id) or a whole document, in one write: everything
    or nothing. Needs `tenant.admin` and every permission doing it by hand would. 422 with paths into the document
    (`template.booking_types.2.rules.0.days`) or the parameters (`parameters.seats`). Records shared by the tenant
    (calendars, resource types, resources) are matched by `id` or `external_id`; sample bookings (`samples`) are best
    effort: one a rule or the capacity check rejects is left out with a warning. `dry_run`: 200, and nothing is kept."""
    applied = s.templates.apply(body)
    if body.dry_run:
        response.status_code = 200
    return applied


@templates.get("/workspaces/{workspace_id}/template", responses=problems())
def export_workspace(
    s: Session,
    workspace_id: uuid.UUID,
    resources: Annotated[
        bool, Query(description="The tree's resources too, with the fields you may see, and their nodes.")
    ] = False,
    locale: Annotated[
        str | None,
        Query(
            min_length=2,
            max_length=35,
            pattern=TEXT_LOCALE_PATTERN,
            description="Write every name, label and description as localized text in this language, like `de`: a "
            "language of 2 or 3 letters, then any subtags, as the template format's localized text takes.",
        ),
    ] = None,
) -> dict[str, Any]:
    """The workspace's setup as a template, for `workspace.admin`: the workspace, its booking types, quotas (without
    people's allowances and grants), blocked periods and the tree's groups, and the resource types and calendars its
    resources use, with their ids, so applying it in this tenant uses them again. Never bookings. Without `resources`,
    a group under a resource's node takes its place, and a blocked period on a resource's node is left out."""
    return s.templates.export(workspace_id, resources=resources, locale=locale)
