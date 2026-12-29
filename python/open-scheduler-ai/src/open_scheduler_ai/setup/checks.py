"""The checks of a setup turn's answer (M9 spec §3.3), in order, stopping at the
first that fails:

1. one JSON object with `template`, an object, and `summary`, a non-empty string (cut to `MAX_SUMMARY`); other keys
   are ignored, and without samples asked for, `bookings` is removed;
2. no `id` or `external_id` on an item that would match a record of the organization, and no people named on a
   resource (`user_id`, a principals field, also through a parameter's default) or groups in a quota (`group_ids`),
   whom the model can only make up and the preview doesn't show;
3. `describe` in the locale, which checks the document first (`check_document`);
4. a dry run of applying it, as the person, with the parameters' defaults and the samples as asked.

Errors are the API's: `{code, path, params}`. A dry run the person may not make is final; anything else repairable,
but for a failure the checks don't expect, which is final as `ai.setup_failed`."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Final, cast

from open_scheduler.engine.fields import Issue, is_principal
from open_scheduler.errors import Forbidden, SchedulerError, ValidationFailed
from open_scheduler.schemas import TemplateApplyIn, TemplateDescriptionIn
from open_scheduler.service import SchedulerSession
from open_scheduler.templates import SECTIONS

__all__ = ["MAX_SUMMARY", "Checked", "Failed", "check_answer", "error"]

MAX_SUMMARY: Final = 1000
"""The summary's longest, in characters; a longer one is cut (spec §3.4)."""

_RECORD_IDS: Final = ("id", "external_id")


@dataclass(frozen=True)
class Checked:
    """An answer that passed: the document as checked, the summary, and the dry run's warnings."""

    template: dict[str, Any]
    summary: str
    warnings: list[dict[str, Any]] = field(default_factory=lambda: list[dict[str, Any]]())


@dataclass(frozen=True)
class Failed:
    """An answer that didn't: the errors, and whether no repair can help (`final`)."""

    errors: list[dict[str, Any]]
    final: bool = False


def error(code: str, path: Sequence[str | int] = (), **params: object) -> dict[str, Any]:
    return {"code": code, "path": list(path), "params": dict(params)}


def _of(issues: Sequence[Issue]) -> list[dict[str, Any]]:
    return [{"code": i.code, "path": list(i.path), "params": dict(i.params)} for i in issues]


def _shape(data: object) -> tuple[dict[str, Any], str] | Failed:
    if not isinstance(data, Mapping):
        return Failed([error("value.invalid", (), reason="dict_type")])
    answer = cast(Mapping[str, object], data)
    errors: list[dict[str, Any]] = []
    template = answer.get("template")
    if template is None:
        errors.append(error("value.required", ("template",)))
    elif not isinstance(template, dict):
        errors.append(error("value.invalid", ("template",), reason="dict_type"))
    summary = answer.get("summary")
    if isinstance(summary, str):
        summary = summary.replace("\x00", "")  # PostgreSQL can't store a NUL in text
    if summary is not None and not isinstance(summary, str):
        errors.append(error("value.invalid", ("summary",), reason="string_type"))
    elif summary is None or not summary.strip():
        errors.append(error("value.required", ("summary",)))
    if errors:
        return Failed(errors)
    return cast(dict[str, Any], template), cast(str, summary).strip()[:MAX_SUMMARY]


def _record_ids(template: Mapping[str, Any]) -> list[dict[str, Any]]:
    """`id` and `external_id` where applying would match the organization's records by them (decision 7): on the
    workspace and on any section's item. A principal's `id`, deeper, names a user or group, as it should."""
    found: list[dict[str, Any]] = []
    defaults = _defaults(template)
    workspace = template.get("workspace")
    if isinstance(workspace, Mapping):
        found += [
            error("value.invalid", ("template", "workspace", key), reason="ai_ids")
            for key in _RECORD_IDS
            if key in cast(Mapping[str, object], workspace)
        ]
    for section in SECTIONS:
        items = template.get(section)
        if not isinstance(items, list):
            continue
        for index, item in enumerate(cast(list[object], items)):
            if isinstance(item, Mapping):
                found += [
                    error("value.invalid", ("template", section, index, key), reason="ai_ids")
                    for key in _RECORD_IDS
                    if key in cast(Mapping[str, object], item)
                ]
                if section == "resources":
                    found += _people(cast(Mapping[str, object], item), ("template", section, index), defaults)
                if section == "quotas" and cast(Mapping[str, object], item).get("group_ids"):
                    found.append(error("value.invalid", ("template", section, index, "group_ids"), reason="ai_ids"))
    return found


def _defaults(template: Mapping[str, Any]) -> dict[str, object]:
    """The parameters' defaults by key, in a document not checked yet: what isn't a parameter is passed over."""
    parameters = template.get("parameters")
    found: dict[str, object] = {}
    for item in cast(list[object], parameters) if isinstance(parameters, list) else []:
        if isinstance(item, Mapping):
            parameter = cast(Mapping[str, object], item)
            key = parameter.get("key")
            if isinstance(key, str):
                found[key] = parameter.get("default")
    return found


def _given(value: object, defaults: Mapping[str, object]) -> object:
    """`value`, or for a `$param` its parameter's default, as applying would put it there."""
    if not isinstance(value, dict):
        return value
    mapping = cast(dict[str, object], value)
    if set(mapping) != {"$param"}:
        return mapping
    key = mapping["$param"]
    return defaults.get(key) if isinstance(key, str) else None


def _names_someone(value: object, defaults: Mapping[str, object]) -> bool:
    """Whether a field's value is a list with a principal in it, the parameters' defaults filled in at any of its
    levels: the whole list, an entry, an entry's `kind` or `id`."""
    value = _given(value, defaults)
    if not isinstance(value, list):
        return False
    for item in cast(list[object], value):
        entry = _given(item, defaults)
        if isinstance(entry, dict):
            entry = {key: _given(part, defaults) for key, part in cast(dict[str, object], entry).items()}
        if is_principal(entry):
            return True
    return False


def _people(
    resource: Mapping[str, object], at: tuple[str | int, ...], defaults: Mapping[str, object]
) -> list[dict[str, Any]]:
    """A resource's `user_id` and the principals fields that name someone, also through a
    parameter's default: ids the model made up, which the preview doesn't show, so the admin would create them unseen.
    A parameter without a default is the admin's to fill in."""
    found: list[dict[str, Any]] = []
    if "user_id" in resource:
        found.append(error("value.invalid", (*at, "user_id"), reason="ai_ids"))
    fields = resource.get("fields")
    if isinstance(fields, Mapping):
        for key, value in cast(Mapping[str, object], fields).items():
            if _names_someone(value, defaults):
                found.append(error("value.invalid", (*at, "fields", key), reason="ai_ids"))
    return found


def _problem(failure: SchedulerError) -> Failed:
    if isinstance(failure, ValidationFailed):
        return Failed(_of(failure.issues) or [error(failure.code)])
    if isinstance(failure, Forbidden):
        return Failed([error(failure.code, (), **failure.params)], final=True)
    if failure.status == 409:
        path = failure.params.get("path")
        where = cast(list[str | int], path) if isinstance(path, list) else ["template"]
        return Failed([error(failure.code, where, **{k: v for k, v in failure.params.items() if k != "path"})])
    return Failed([error("ai.setup_failed")], final=True)


def check_answer(data: object, *, person: SchedulerSession, locale: str, samples: bool) -> Checked | Failed:
    """`data`, a turn's answer, checked; `person`: a session as the person who asked (their id and groups)."""
    shaped = _shape(data)
    if isinstance(shaped, Failed):
        return shaped
    template, summary = shaped
    if not samples:
        template = {key: value for key, value in template.items() if key != "bookings"}
    ids = _record_ids(template)
    if ids:
        return Failed(ids)
    try:
        person.templates.describe(TemplateDescriptionIn(template=template, locale=locale))
        applied = person.templates.apply(
            TemplateApplyIn(template=template, locale=locale, samples=samples, dry_run=True)
        )
    except SchedulerError as failure:
        return _problem(failure)
    warnings = [warning.model_dump(mode="json") for warning in applied.warnings]
    return Checked(template, summary, warnings)
