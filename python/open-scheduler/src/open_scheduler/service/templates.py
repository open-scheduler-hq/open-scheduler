"""Workspace templates (M4 spec §13): the packs' templates, listed and given, for any signed-in user. They belong to
the server, not to a tenant: every tenant sees the same ones."""

import copy
from typing import TYPE_CHECKING, Any

from ..errors import NotFound
from ..schemas import TemplateSummaryOut
from ..templates import localized, parameter_defs
from .context import Context

if TYPE_CHECKING:
    from . import SchedulerSession

__all__ = ["Templates"]


class Templates:
    def __init__(self, ctx: Context, session: "SchedulerSession") -> None:
        self._ctx = ctx
        self._session = session  # applying a template calls the session's services (M4 spec §13.3)

    def list(self, locale: str = "en") -> list[TemplateSummaryOut]:
        """The packs' templates by id, their names, descriptions and parameters in `locale` (falling back to English,
        then to the first text given)."""
        listed: list[TemplateSummaryOut] = []
        for name, document in sorted(self._ctx.plugins.templates.items()):
            description = localized(document.get("description"), locale)
            listed.append(
                TemplateSummaryOut(
                    id=name,
                    name=str(localized(document["name"], locale)),
                    description=description if isinstance(description, str) else None,
                    parameters=parameter_defs(document, locale),
                )
            )
        return listed

    def get(self, template_id: str) -> dict[str, Any]:
        """A pack's template, as its pack gives it; `NotFound` for one no active plugin has."""
        document = self._ctx.plugins.templates.get(template_id)
        if document is None:
            raise NotFound(f"There's no template {template_id!r}.")
        return copy.deepcopy(document)
