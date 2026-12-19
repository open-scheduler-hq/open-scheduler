"""Checking products' declarations when plugins load (M10 spec §2.1), and the answers a wizard question takes.

`check_product` raises a `PluginError` naming the plugin, the product and the field for an unknown template, a role
naming an unknown permission, an unknown delivery kind and the rest below; `check_answer` says what is wrong with one
answer, for a declaration's defaults here and for the answers activation is given.
"""

import re
from collections.abc import Mapping
from datetime import date
from typing import Any, Final, cast

from ..permissions import PRESETS, RoleModel, known_permission
from .declarations import PAGE_VIEWS, WIZARD_KINDS, PluginError, Product, WizardQuestion

__all__ = ["MAX_ROLE_NAME", "check_answer", "check_product"]

MAX_ROLE_NAME: Final = 150
"""The longest English role name: activation may add the product's name to it, and a role's name holds 200."""

MAX_TEXT: Final = 200
MAX_ITEMS: Final = 100

_KEY: Final = re.compile(r"[a-z][a-z0-9_]{0,63}")
_TAG: Final = re.compile(r"[a-z][a-z0-9]*(-[a-z0-9]+)+")
_TIME: Final = re.compile(r"([01][0-9]|2[0-3]):[0-5][0-9]")


def _is_key(value: object) -> bool:
    """A declared id or key: a plugin may hand anything, whatever its type says."""
    return isinstance(value, str) and _KEY.fullmatch(value) is not None


def _text(value: object) -> str | None:
    if not isinstance(value, str):
        return "a text"
    if not value.strip():
        return "a text that isn't empty"
    if "\x00" in value:  # PostgreSQL refuses one in a string
        return "a text without a NUL character"
    if len(value.strip()) > MAX_TEXT:
        return f"a text of at most {MAX_TEXT} characters"
    return None


def check_answer(question: WizardQuestion, value: object) -> str | None:
    """None when `value` answers `question`, or what it should be."""
    match question.kind:
        case "text":
            return _text(value)
        case "number":
            ok = isinstance(value, (int, float)) and not isinstance(value, bool)
            return None if ok else "a number"
        case "choice":
            values = [option.value for option in question.options]
            return None if value in values else f"one of {', '.join(values)}"
        case "time":
            return None if isinstance(value, str) and _TIME.fullmatch(value) else "a time, HH:MM"
        case "date":
            if isinstance(value, str) and len(value) == 10:
                try:
                    date.fromisoformat(value)
                except ValueError:
                    pass
                else:
                    return None
            return "a date, YYYY-MM-DD"
        case "month":
            ok = isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= 12
            return None if ok else "a month, 1 to 12"
        case "list":
            if not isinstance(value, list):
                return f"a list of at most {MAX_ITEMS} texts"
            items = cast(list[object], value)
            if len(items) > MAX_ITEMS:
                return f"a list of at most {MAX_ITEMS} texts"
            return "a list of texts that aren't empty" if any(_text(item) for item in items) else None


TENANT_WIDE: Final = ("calendars", "resource_types", "resources")
"""A template's sections whose items outlive a product's workspace: activating again finds them by external id."""


def _unnamed_shared_item(document: Mapping[str, Any]) -> str | None:
    """What's wrong with the template's tenant-wide items, or None."""
    for section in TENANT_WIDE:
        for index, item in enumerate(cast(list[object], document.get(section) or [])):
            if not isinstance(item, Mapping) or not cast(Mapping[str, object], item).get("external_id"):
                return (
                    f"{section}.{index} has no external_id: a product's tenant-wide items need one, so activating it "
                    "again after a remove finds them rather than making them twice"
                )
    return None


def check_product(
    plugin: str,
    product: Product,
    *,
    templates: Mapping[str, Mapping[str, Any]],
    role_model: RoleModel,
    messages: Mapping[str, str],
    has_ui_module: bool,
) -> None:
    """Raise a `PluginError` for what is wrong with `plugin`'s `product`. `messages`: the plugin's English texts. The
    notice texts are checked by the caller, which knows the kinds."""

    def wrong(place: str, what: str) -> PluginError:
        return PluginError(f"plugin {plugin!r}: product {product.id!r}: {place}: {what} (M10 spec §2.1)")

    def message(place: str, key: object) -> None:
        if not isinstance(key, str) or key not in messages:
            raise wrong(place, f"{key!r} isn't a key of the plugin's English messages")

    message("name", product.name)
    message("description", product.description)
    for place, name in (("template", product.template), ("samples", product.samples)):
        if name is not None and name not in templates:
            raise wrong(place, f"there's no template {name!r}")
        if name is not None and (problem := _unnamed_shared_item(templates[name])) is not None:
            raise wrong(place, problem)
    for place in ("setup", "defaults", "teardown"):
        value = getattr(product, place)
        if (value is not None or place == "setup") and not callable(value):
            raise wrong(place, f"{value!r} isn't callable")
    _check_wizard(product, wrong, message)
    _check_roles(product, role_model, messages, wrong, message)
    _check_pages(product, role_model, has_ui_module, wrong, message)


def _check_wizard(product: Product, wrong: Any, message: Any) -> None:
    keys: set[str] = set()
    for index, question in enumerate(product.wizard):
        at = f"wizard.{index}"
        if not _is_key(question.key) or question.key in keys:
            raise wrong(f"{at}.key", f"{question.key!r} isn't a new key of lowercase letters, digits and _")
        keys.add(question.key)
        if question.kind not in WIZARD_KINDS:
            raise wrong(f"{at}.kind", f"{question.kind!r} isn't one of {', '.join(sorted(WIZARD_KINDS))}")
        message(f"{at}.label", question.label)
        if question.help is not None:
            message(f"{at}.help", question.help)
        if question.kind == "choice":
            values = [option.value for option in question.options]
            if not values or len(set(values)) != len(values):
                raise wrong(f"{at}.options", "a choice needs options with different values")
            for number, option in enumerate(question.options):
                message(f"{at}.options.{number}.label", option.label)
        elif question.options:
            raise wrong(f"{at}.options", "only a choice has options")
        if question.default is not None and (reason := check_answer(question, question.default)) is not None:
            raise wrong(f"{at}.default", f"{question.default!r} isn't {reason}")


def _check_roles(
    product: Product, role_model: RoleModel, messages: Mapping[str, str], wrong: Any, message: Any
) -> None:
    ids: set[str] = set()
    for index, role in enumerate(product.roles):
        at = f"roles.{index}"
        if not _is_key(role.id) or role.id in ids:
            raise wrong(f"{at}.id", f"{role.id!r} isn't a new id of lowercase letters, digits and _")
        ids.add(role.id)
        message(f"{at}.name", role.name)
        if len(messages[role.name]) > MAX_ROLE_NAME:
            raise wrong(f"{at}.name", f"a role's name is at most {MAX_ROLE_NAME} characters")
        if role.preset is not None and role.preset not in PRESETS:
            raise wrong(f"{at}.preset", f"{role.preset!r} isn't one of {', '.join(PRESETS)}")
        for place, names in (
            ("permissions", role.permissions),
            ("organization_permissions", role.organization_permissions),
        ):
            for name in names:
                if not known_permission(role_model, name):
                    raise wrong(f"{at}.{place}", f"unknown permission {name!r}")
        if not role.permissions and not role.organization_permissions and role.preset is None:
            raise wrong(at, "a role holds a preset or at least one permission")
    for place, role_id in (("invited", product.default_roles.invited), ("external", product.default_roles.external)):
        if role_id is not None and role_id not in ids:
            raise wrong(f"default_roles.{place}", f"{role_id!r} isn't one of the product's roles")


def _check_pages(product: Product, role_model: RoleModel, has_ui_module: bool, wrong: Any, message: Any) -> None:
    ids: set[str] = set()
    for index, page in enumerate(product.pages):
        at = f"pages.{index}"
        if not _is_key(page.id) or page.id in ids:
            raise wrong(f"{at}.id", f"{page.id!r} isn't a new id of lowercase letters, digits and _")
        ids.add(page.id)
        message(f"{at}.label", page.label)
        delivery = dict(page.delivery)
        kind = delivery.get("kind")
        if kind == "builtin":
            if not isinstance(delivery.get("page"), str) or not delivery["page"]:
                raise wrong(f"{at}.delivery", "a builtin page names its page")
        elif kind == "generic":
            if delivery.get("view") not in PAGE_VIEWS:
                raise wrong(f"{at}.delivery", f"a generic page's view is one of {', '.join(sorted(PAGE_VIEWS))}")
        elif kind == "element":
            tag = delivery.get("tag")
            if not isinstance(tag, str) or not _TAG.fullmatch(tag):
                raise wrong(f"{at}.delivery", f"{tag!r} isn't a custom element's name (lowercase, with a -)")
            if not has_ui_module:
                raise wrong(f"{at}.delivery", "an element page needs the plugin's ui_module")
        else:
            raise wrong(f"{at}.delivery", f"the kind {kind!r} isn't builtin, generic or element")
        for name in page.permissions:
            if not known_permission(role_model, name):
                raise wrong(f"{at}.permissions", f"unknown permission {name!r}")
    if product.home is not None and product.home not in ids:
        raise wrong("home", f"{product.home!r} isn't one of the product's pages")
    if product.home is None and product.pages:
        raise wrong("home", "a product with pages names the one users land on")
