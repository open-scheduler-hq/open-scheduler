"""Products (M10 spec §2): the declarations the plugins offer, and activating one for the tenant.

Activation is one write: the declaration's template makes the workspace, which records its product and takes the
external id `product:<id>`; the product's roles are made (or found by their external ids); then the declaration's
`setup` turns the wizard's answers into records. A second activation finds the workspace and changes nothing, which is
how a host retries after its own write failed (§2.3).
"""

import copy
import uuid
from collections.abc import Callable, Mapping
from typing import TYPE_CHECKING, Any, Final

from sqlalchemy import select

from ..engine.fields import Issue
from ..errors import NotFound, ValidationFailed
from ..i18n import pick, text
from ..ids import uuid7
from ..plugins.declarations import Product, WizardQuestion
from ..plugins.products import check_answer
from ..schemas import (
    ProductActivationOut,
    ProductOut,
    ProductPageOut,
    ProductRoleOut,
    RoleIn,
    TemplateApplyIn,
    WizardOptionOut,
    WizardQuestionOut,
    WorkspaceOut,
)
from ..storage.base import utcnow
from ..storage.models import Role, RoleAssignment, Workspace
from ..templates import parameter_defs
from . import events
from .carry_over import note_locale
from .context import PRODUCT_PREFIX, Context
from .convert import role_assignment_out, workspace_out
from .roles import catch_up_presets, make_role
from .template_apply import Loader
from .workspaces import delete_product_workspace

if TYPE_CHECKING:
    from . import SchedulerSession

__all__ = ["Products", "give_default_roles", "role_scope"]

MAX_NAME: Final = 200
"""A role's name's length (`RoleIn.name`)."""
ORGANIZATION = ":organization"
"""The suffix of a role's organization-wide part's key and external id."""


def role_scope(external_id: str | None) -> tuple[str, bool] | None:
    """For a product's role's external id, its product's id and whether it is the organization-wide part; None for a
    role of no product."""
    if external_id is None or not external_id.startswith(PRODUCT_PREFIX):
        return None
    parts = external_id[len(PRODUCT_PREFIX) :].split(":")
    if len(parts) == 2:
        return parts[0], False
    if len(parts) == 3 and parts[2] == ORGANIZATION[1:]:
        return parts[0], True
    return None


class Products:
    def __init__(self, ctx: Context, session: "SchedulerSession") -> None:
        self._ctx = ctx
        self._session = session  # activation calls the session's services, as applying a template does

    # --- the declarations ---------------------------------------------------------------------------------------------

    def declared(self) -> list[ProductOut]:
        """The active plugins' products, in the order people see. Asks no permission: they are the installation's."""
        plugins = self._ctx.plugins
        return [_product_out(plugins.product_plugins[pid], plugins.products[pid]) for pid in plugins.products]

    def wizard(self, product_id: str, basics: Mapping[str, Any] | None = None) -> list[WizardQuestionOut]:
        """The product's wizard questions, their defaults those of the organization's `basics` (`country`,
        `time_zone`, …) when the product gives defaults (M10 spec §8.1). 404 for an unknown product."""
        product = self._product(product_id)
        defaults = _defaults(product, basics or {})
        return [_question_out(question, defaults.get(question.key, question.default)) for question in product.wizard]

    # --- the tenant's -------------------------------------------------------------------------------------------------

    def workspace_ids(self) -> dict[str, uuid.UUID]:
        """The tenant's products' workspaces' ids, by product id, declared or not. Asks no permission."""
        with self._ctx.read() as s:
            found = s.execute(select(Workspace.product, Workspace.id).where(Workspace.product.is_not(None)))
            return {str(product): id for product, id in found}

    def workspace_of(self, product_id: str) -> WorkspaceOut | None:
        """The product's workspace, as `workspaces.get` gives it to the user, or None when it has none."""
        found = self.workspace_ids().get(product_id)
        return self._session.workspaces.get(found) if found is not None else None

    def workspaces(self, *, uses_people: bool | None = None) -> list[WorkspaceOut]:
        """The workspaces of the tenant's declared products the user may view; with `uses_people`, only those whose
        product holds (or doesn't hold) the organization's people (M10 spec §4.1)."""
        products = self._ctx.plugins.products
        with self._ctx.read() as s:
            rows = s.scalars(select(Workspace).where(Workspace.product.is_not(None)).order_by(Workspace.name))
            found: list[WorkspaceOut] = []
            for row in rows:
                product = products.get(str(row.product))
                if product is None or (uses_people is not None and product.uses_people != uses_people):
                    continue
                out = workspace_out(row)
                if self._ctx.allowed("workspace.view", out):
                    found.append(out)
            return found

    def activate(
        self,
        product_id: str,
        answers: Mapping[str, Any],
        *,
        parameters: Mapping[str, Any] | None = None,
        samples: bool = False,
    ) -> ProductActivationOut:
        """Activate the product for the tenant (M10 spec §2.3), for `tenant.admin`, in one write. `answers`: the
        wizard's, checked first (422 at `answers.<key>`: `value.unknown`, `value.invalid`, `value.required`), a
        missing one taking its default; `parameters`: the template's parameters the host gives (the organization's
        basics), which answers of the same key replace; `samples`: apply the product's `samples` template, with its
        sample bookings (a sample organization, §8.3). 404 for a product no active plugin offers; 409
        `product.active` when another write activated it at the same moment."""
        product = self._product(product_id)
        with self._ctx.read():
            self._ctx.authorize("tenant.admin", None)
        locale = note_locale(self._ctx.hooks, self._ctx.tenant_id, self._ctx.locale)  # the hooks read outside a write
        return self._activate(product, answers, parameters or {}, samples, locale)

    def remove(self, product_id: str) -> None:
        """Delete the product's workspace and all it holds, after the declaration's `teardown`, for `tenant.admin`; its
        roles and their assignments stay. Works for a product no active plugin offers any more (without its
        teardown). 404 when the tenant has no workspace of the product."""
        with self._ctx.write() as s:
            self._ctx.authorize("tenant.admin", None)
            found = s.scalar(select(Workspace).where(Workspace.product == product_id))
            if found is None:
                raise NotFound(f"the product {product_id!r} has no workspace here")
            product = self._ctx.plugins.products.get(product_id)
            if product is not None and product.teardown is not None:
                product.teardown(self._session, workspace_out(found))
            delete_product_workspace(self._session, found.id)

    # --- activation ---------------------------------------------------------------------------------------------------

    def _product(self, product_id: str) -> Product:
        product = self._ctx.plugins.products.get(product_id)
        if product is None:
            raise NotFound(f"There's no product {product_id!r}.")
        return product

    def _activate(
        self, product: Product, answers: Mapping[str, Any], parameters: Mapping[str, Any], samples: bool, locale: str
    ) -> ProductActivationOut:
        with self._ctx.write() as s:
            existing = s.scalar(select(Workspace).where(Workspace.product == product.id))
            if existing is not None:
                return ProductActivationOut(
                    workspace=workspace_out(existing), roles=self._roles(s, product), created=False
                )
            checked = _checked_answers(product.wizard, answers, _defaults(product, parameters))
            template = (product.samples or product.template) if samples else product.template
            document = copy.deepcopy(self._ctx.plugins.templates[template])
            keys = {definition.key for definition in parameter_defs(document, locale)}
            given = {key: value for key, value in parameters.items() if key in keys}
            from_answers = {key: value for key, value in checked.items() if key in keys}
            data = TemplateApplyIn(
                template=template, parameters={**given, **from_answers}, locale=locale, samples=samples
            )
            wanted = {p for role in product.roles for p in (*role.permissions, *role.organization_permissions)}
            catch_up_presets(self._ctx, s, wanted)
            try:
                applied = Loader(self._session, self._ctx, document, data, product=product.id).run()
            except ValidationFailed as error:
                raise _at_answers(error, set(from_answers)) from error
            roles = self._make_roles(s, product, locale)
            product.setup(self._session, applied.workspace, checked)
            workspace = s.get(Workspace, applied.workspace.id, populate_existing=True)
            assert workspace is not None
            return ProductActivationOut(workspace=workspace_out(workspace), roles=roles, created=True)

    def _roles(self, s: Any, product: Product) -> dict[str, uuid.UUID]:
        """The product's roles the tenant has, by key (`<role>`, `<role>:organization`)."""
        prefix = f"{PRODUCT_PREFIX}{product.id}:"
        rows = s.execute(select(Role.external_id, Role.id).where(Role.external_id.startswith(prefix, autoescape=True)))
        return {str(external_id)[len(prefix) :]: id for external_id, id in rows}

    def _make_roles(self, s: Any, product: Product, locale: str) -> dict[str, uuid.UUID]:
        """Each role's parts (M10 spec §3.2): the workspace part with its preset's permissions and its own, the
        organization-wide part with its `organization_permissions`; one found by its external id is kept as it is.
        A name another role holds gets the product's name in brackets."""
        found = self._roles(s, product)
        plugin = self._ctx.plugins.product_plugins[product.id]
        messages = self._ctx.plugins.messages.get(plugin, {})
        product_name = _message(messages, product.name, locale)
        presets = self._ctx.plugins.role_model.presets
        made: dict[str, uuid.UUID] = {}
        for role in product.roles:
            name = _message(messages, role.name, locale)
            own = [*(presets[role.preset] if role.preset is not None else ()), *role.permissions]

            def organization_wide(base: str) -> str:
                return text("product.role_organization", locale, name=base)

            parts: list[tuple[str, Callable[[str], str], list[str]]] = [
                (role.id, _same, list(dict.fromkeys(own))),
                (f"{role.id}{ORGANIZATION}", organization_wide, list(dict.fromkeys(role.organization_permissions))),
            ]
            for key, wrap, permissions in parts:
                if not permissions:
                    continue
                if key in found:
                    made[key] = found[key]
                    continue
                label = _named(name, wrap)
                if s.scalar(select(Role.id).where(Role.name == label).limit(1)) is not None:
                    label = _named(name, _bracketed(wrap, product_name))
                data = RoleIn(name=label, permissions=permissions, external_id=f"{PRODUCT_PREFIX}{product.id}:{key}")
                made[key] = make_role(self._session, data).id
        return made


def give_default_roles(ctx: Context, user_id: str, kind: str) -> list[uuid.UUID]:
    """Assign `user_id` each active product's default role for `kind` (`invited`, `external`; M10 spec §2.1), in one
    write and asking no hook: its workspace part in the product's workspace, its organization part tenant-wide, those
    the tenant has. One the user holds already is kept. The assignments' ids, made or found; the events name `ctx`'s
    user as their actor."""
    given: list[uuid.UUID] = []
    with ctx.write() as s:
        workspaces = {str(product): id for product, id in s.execute(select(Workspace.product, Workspace.id))}
        for product_id, product in sorted(ctx.plugins.products.items()):
            role = getattr(product.default_roles, kind)
            workspace_id = workspaces.get(product_id)
            if role is None or workspace_id is None:
                continue
            for key, scope in ((role, workspace_id), (f"{role}{ORGANIZATION}", None)):
                found = s.scalar(select(Role).where(Role.external_id == f"{PRODUCT_PREFIX}{product_id}:{key}"))
                if found is None:
                    continue
                where = RoleAssignment.workspace_id.is_(None) if scope is None else RoleAssignment.workspace_id == scope
                held = s.scalar(
                    select(RoleAssignment).where(
                        RoleAssignment.role_id == found.id,
                        RoleAssignment.principal_kind == "user",
                        RoleAssignment.principal_id == user_id,
                        where,
                    )
                )
                if held is None:
                    now = utcnow()
                    held = RoleAssignment(
                        id=uuid7(),
                        role_id=found.id,
                        principal_kind="user",
                        principal_id=user_id,
                        workspace_id=scope,
                        created_at=now,
                        updated_at=now,
                    )
                    s.add(held)
                    s.flush()
                    events.created(s, "role_assignment", role_assignment_out(held, found), workspace_id=scope)
                given.append(held.id)
    return given


# --- helpers ----------------------------------------------------------------------------------------------------------


def _message(messages: Mapping[str, Mapping[str, str]], key: str, locale: str) -> str:
    """A plugin's text in `locale` (a regional one falling back to its language), else in English, else the key."""
    return pick(messages, locale).get(key) or key


def _same(base: str) -> str:
    return base


def _bracketed(wrap: Callable[[str], str], product_name: str) -> Callable[[str], str]:
    """`wrap`, with the product's name in brackets after it: for a name another role holds."""
    return lambda base: f"{wrap(base)} ({product_name})"


def _named(base: str, wrap: Callable[[str], str]) -> str:
    """`wrap(base)`, a role's name, within a name's length: `base` shortened with an ellipsis when it's too long."""
    label = wrap(base)
    over = len(label) - MAX_NAME
    if 0 < over < len(base):
        label = wrap(base[: len(base) - over - 1] + "…")
    return label[:MAX_NAME]


def _defaults(product: Product, basics: Mapping[str, Any]) -> dict[str, Any]:
    """The wizard's defaults for the organization's basics: each question's own, replaced by the product's."""
    defaults = {question.key: question.default for question in product.wizard}
    if product.defaults is not None:
        defaults.update(product.defaults(basics))
    return copy.deepcopy(defaults)  # a `setup` that changes its answers changes no declaration


def _checked_answers(
    questions: tuple[WizardQuestion, ...], answers: Mapping[str, Any], defaults: Mapping[str, Any]
) -> dict[str, Any]:
    """The answers, each checked against its question, a missing one taking its default; every problem at once."""
    issues: list[Issue] = []
    known = {question.key for question in questions}
    issues.extend(Issue("value.unknown", ("answers", key)) for key in answers if key not in known)
    checked: dict[str, Any] = {}
    for question in questions:
        value = answers.get(question.key, defaults.get(question.key))
        if value is None:
            if question.required:
                issues.append(Issue("value.required", ("answers", question.key)))
            continue
        reason = check_answer(question, value)
        if reason is not None:
            issues.append(Issue("value.invalid", ("answers", question.key), {"expected": reason}))
            continue
        checked[question.key] = value
    if issues:
        raise ValidationFailed(issues)
    return checked


def _at_answers(error: ValidationFailed, keys: set[str]) -> ValidationFailed:
    """The template's errors at `parameters.<key>` for a parameter an answer gave, moved to `answers.<key>`."""
    moved = [
        Issue(i.code, ("answers", *i.path[1:]), i.params)
        if len(i.path) > 1 and i.path[0] == "parameters" and i.path[1] in keys
        else i
        for i in error.issues
    ]
    return ValidationFailed(moved, error.detail)


def _question_out(question: WizardQuestion, default: Any) -> WizardQuestionOut:
    return WizardQuestionOut(
        key=question.key,
        kind=question.kind,
        label=question.label,
        help=question.help,
        default=default,
        required=question.required,
        options=[WizardOptionOut(value=o.value, label=o.label) for o in question.options],
    )


def _product_out(plugin: str, product: Product) -> ProductOut:
    return ProductOut(
        id=product.id,
        plugin=plugin,
        name=product.name,
        description=product.description,
        template=product.template,
        samples=product.samples,
        uses_people=product.uses_people,
        roles=[
            ProductRoleOut(
                id=role.id,
                name=role.name,
                permissions=list(role.permissions),
                organization_permissions=list(role.organization_permissions),
                preset=role.preset,
            )
            for role in product.roles
        ],
        pages=[
            ProductPageOut(
                id=page.id,
                label=page.label,
                icon=page.icon,
                delivery=dict(page.delivery),
                permissions=list(page.permissions),
            )
            for page in product.pages
        ],
        home=product.home,
    )
