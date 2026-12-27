"""Workspace templates (M4 spec §13): the packs' templates, listed and given, for any signed-in user. They belong to
the server, not to a tenant: every tenant sees the same ones."""

import copy
import re
import uuid
from typing import TYPE_CHECKING, Any

from ..engine.fields import Issue, validate_values
from ..engine.texts import TEXT_LOCALE_PATTERN
from ..errors import NotFound, ValidationFailed
from ..schemas import (
    TemplateAppliedOut,
    TemplateApplyIn,
    TemplateDescriptionIn,
    TemplateDescriptionOut,
    TemplateSummaryOut,
)
from ..templates import check_document, localized, parameter_defaults, parameter_defs, template_preview
from .context import Context
from .template_apply import Loader
from .template_export import Exporter

if TYPE_CHECKING:
    from . import SchedulerSession

__all__ = ["Templates"]


class Templates:
    def __init__(self, ctx: Context, session: "SchedulerSession") -> None:
        self._ctx = ctx
        self._session = session  # applying a template calls the session's services (M4 spec §13.3)

    def list(self, locale: str = "en") -> list[TemplateSummaryOut]:
        """The packs' templates by id, their names, descriptions and parameters in `locale` (falling back to English,
        then to the first text given), and the product each is for."""
        products = self._ctx.plugins.products.values()
        makes = {name: product.id for product in products for name in (product.template, product.samples) if name}
        listed: list[TemplateSummaryOut] = []
        for name, document in sorted(self._ctx.plugins.templates.items()):
            description = localized(document.get("description"), locale)
            listed.append(
                TemplateSummaryOut(
                    id=name,
                    name=str(localized(document["name"], locale)),
                    description=description if isinstance(description, str) else None,
                    product=makes.get(name),
                    parameters=parameter_defs(document, locale),
                    defaults=parameter_defaults(document),
                )
            )
        return listed

    def get(self, template_id: str) -> dict[str, Any]:
        """A pack's template, as its pack gives it; `NotFound` for one no active plugin has."""
        document = self._ctx.plugins.templates.get(template_id)
        if document is None:
            raise NotFound(f"There's no template {template_id!r}.")
        return copy.deepcopy(document)

    def describe(self, data: TemplateDescriptionIn) -> TemplateDescriptionOut:
        """A template's name, description and parameters in `data.locale`, after the checks `apply` makes, and its
        preview with `data.parameters` (M9 spec §3.5); a pack's by id, for any signed-in user, or a whole document,
        for one who may apply it (`tenant.admin`), refused before the document is read, which takes time and memory.
        Touches no tenant data. The parameters are checked as values: an unknown key or
        an invalid value is refused at `parameters.<key>`; a required one may be missing, and shows as absent."""
        if isinstance(data.template, str):
            found = self._ctx.plugins.templates.get(data.template)
            if found is None:
                raise ValidationFailed([Issue("reference.not_found", ("template",))])
            document: dict[str, Any] = found
        else:
            with self._ctx.read():
                self._ctx.authorize("tenant.admin", None)
            issues = check_document(data.template, field_types=self._ctx.plugins.field_types)
            if issues:
                raise ValidationFailed(issues)
            document = data.template
        defs = parameter_defs(document, data.locale)
        loose = [definition.model_copy(update={"required": False}) for definition in defs]
        wrong = validate_values(loose, data.parameters, self._ctx.plugins.field_types)
        if wrong:
            raise ValidationFailed([Issue(i.code, ("parameters", *i.path[1:]), i.params) for i in wrong])
        description = localized(document.get("description"), data.locale)
        return TemplateDescriptionOut(
            name=str(localized(document["name"], data.locale)),
            description=description if isinstance(description, str) else None,
            parameters=defs,
            defaults=parameter_defaults(document),
            preview=template_preview(document, locale=data.locale, parameters=data.parameters),
        )

    def apply(self, data: TemplateApplyIn) -> TemplateAppliedOut:
        """Make a workspace from a template (M4 spec §13.3), a pack's by id or a whole document, in one write: all of
        it or, on any error, nothing; with `dry_run`, nothing either way. Needs `tenant.admin`, and every check the
        services make along the way. Errors are at their place in the document (`template.booking_types.0.name`), the
        parameters' at `parameters.<key>`; an unknown pack template is `reference.not_found` at `template`. A user
        without `tenant.admin` is refused before the document is read, which takes time and memory."""
        with self._ctx.read():
            self._ctx.authorize("tenant.admin", None)
        if isinstance(data.template, str):
            found = self._ctx.plugins.templates.get(data.template)
            if found is None:
                raise ValidationFailed([Issue("reference.not_found", ("template",))])
            document = copy.deepcopy(found)
        else:
            issues = check_document(data.template, field_types=self._ctx.plugins.field_types)
            if issues:
                raise ValidationFailed(issues)
            document = data.template
        return Loader(self._session, self._ctx, document, data).run()

    def export(self, workspace_id: uuid.UUID, *, resources: bool = False, locale: str | None = None) -> dict[str, Any]:
        """The workspace's setup as a template (M4 spec §13.4), for `workspace.admin`: the workspace, its booking types,
        quotas (without people's allowances and grants), blocked periods and the tree's groups, and the resource types
        and calendars its resources use. `resources`: the resources and their nodes too, with the fields the user may
        see. `locale`: every text as `{locale: text}`; 422 at `locale` for one that the template format's localized text
        doesn't take (`engl`), since applying would refuse the document. Never bookings."""
        if locale is not None and re.fullmatch(TEXT_LOCALE_PATTERN, locale) is None:
            raise ValidationFailed([Issue("value.invalid", ("locale",), {"reason": "string_pattern_mismatch"})])
        return Exporter(self._session, self._ctx, workspace_id, resources=resources, locale=locale).run()
