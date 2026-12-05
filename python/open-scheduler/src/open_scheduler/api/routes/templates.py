"""Workspace templates (M4 spec §13.4): the packs' templates, for any signed-in user."""

from typing import Annotated, Any

from fastapi import Query

from ...schemas import LOCALE_PATTERN, TemplateName, TemplateSummaryOut
from ..routing import Session, make_router, problems

__all__ = ["templates"]

templates = make_router("templates")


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
