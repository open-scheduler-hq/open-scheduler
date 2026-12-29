"""Importing items (M10 spec §6.3, §3.13): the core's resource import of a category's type as the caller, matched by
external id, into Equipment's tree (a row's `path` names its groups); all rows or none. A file with several categories
comes in parts, each one category's rows, in one write that also makes the categories it lacks. Imports, and
their checks, take turns with each other (`lock_imports`); one that may make categories also does with the writes that
add or rename one (`lock_catalogue`). What all the parts change is held before the first of them is written, so that a
booking never holds what a later part waits for."""

import uuid
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic_core import PydanticCustomError

import open_scheduler.data_out.csv_import as csv_import
from open_scheduler.data_out.csv_format import parse_csv
from open_scheduler.data_out.csv_import import ImportTree, hold_for_import, import_resources
from open_scheduler.engine.fields import Issue
from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import IMPORT_MAX_CHARS, ResourceImportOut, ResourceImportRowOut
from open_scheduler.service import SchedulerSession

from .categories import (
    CategoryIn,
    add_category,
    category_row,
    equipment_workspace_id,
    lock_catalogue,
    lock_imports,
    name_free,
)

__all__ = [
    "MAX_PARTS",
    "CatalogueImportIn",
    "CatalogueImportOut",
    "ImportPartIn",
    "ImportPartOut",
    "ItemsImportIn",
    "import_catalogue",
    "import_items",
]

MAX_PARTS = 100  # categories one import fills: each one it lacks is a resource type and a booking type made


class ItemsImportIn(BaseModel):
    """`csv`: the file, comma or semicolon, its columns those of the core's import (`external_id`, `name`, `path`,
    `capacity`, `description`, `field.<key>`); `columns`: its own headers mapped to those; `dry_run`: check everything,
    keep nothing."""

    model_config = ConfigDict(extra="forbid")

    category_id: uuid.UUID
    csv: str = Field(max_length=IMPORT_MAX_CHARS)
    columns: dict[str, str] | None = Field(default=None, max_length=500)
    dry_run: bool = False


class ImportPartIn(BaseModel):
    """One category's rows. `category_id`: a category that is there, or `new_category`: one to make, exactly one of
    the two; `csv`: as `ItemsImportIn`'s."""

    model_config = ConfigDict(extra="forbid")

    category_id: uuid.UUID | None = None
    new_category: CategoryIn | None = None
    csv: str = Field(max_length=IMPORT_MAX_CHARS)

    @model_validator(mode="after")
    def _one_category(self) -> "ImportPartIn":
        if (self.category_id is None) == (self.new_category is None):
            raise PydanticCustomError("value.invalid", "one category is needed", {"reason": "one_category"})
        return self


class CatalogueImportIn(BaseModel):
    """`parts`: each category once; `dry_run`: check everything, keep nothing."""

    model_config = ConfigDict(extra="forbid")

    parts: Annotated[list[ImportPartIn], Field(min_length=1, max_length=MAX_PARTS)]
    dry_run: bool = False

    @model_validator(mode="after")
    def _each_category_once(self) -> "CatalogueImportIn":
        # Two parts of one category could hold the same ID: the second would change what the first has just added.
        ids = [part.category_id for part in self.parts if part.category_id is not None]
        if len(set(ids)) != len(ids):
            raise PydanticCustomError("value.invalid", "each category once", {"reason": "repeated_category"})
        return self


class ImportPartOut(BaseModel):
    """A part's answer. `category_id`: null for a category to be made while nothing is kept; `rows`: each row's
    outcome, numbered within its part."""

    category_id: uuid.UUID | None
    rows: list[ResourceImportRowOut]


class CatalogueImportOut(BaseModel):
    """`applied`: whether every part was kept, which is never on a dry run nor when any row has an error; `parts`: in
    the order asked."""

    applied: bool
    parts: list[ImportPartOut]


class _KeepNothing(Exception):
    def __init__(self, answer: CatalogueImportOut) -> None:
        super().__init__("the import keeps nothing")
        self.answer = answer


def import_items(session: SchedulerSession, data: ItemsImportIn, *, permission: str) -> ResourceImportOut:
    """Import a category's items in one write, once the caller holds `permission` (the catalogue's); 404
    `products.not_a_category` for a type that isn't a category."""
    with session.write() as s:
        workspace = equipment_workspace_id(session)
        session.authorize(permission)
        lock_imports(s, workspace)
        row = category_row(s, data.category_id)
        return import_resources(
            session,
            csv=data.csv,
            resource_type_id=row.resource_type_id,
            match="external_id",
            workspace_id=workspace,
            columns=data.columns or None,
            dry_run=data.dry_run,
        )


def import_catalogue(session: SchedulerSession, data: CatalogueImportIn, *, permission: str) -> CatalogueImportOut:
    """Import every part in one write, once the caller holds `permission`: the categories it lacks are made as the
    plugin (as `POST /equipment/categories` makes one), the items as the caller. One row's error keeps none of it, and
    the parts after it are checked all the same."""
    try:
        with session.write(dry_run=data.dry_run) as s:
            workspace = equipment_workspace_id(session)
            session.authorize(permission)
            _within_limits(data.parts)
            lock_imports(s, workspace)
            if not data.dry_run:  # a check keeps no category: whoever adds one needn't wait for it
                lock_catalogue(s, workspace)
            if len(data.parts) > 1:  # one part's import holds what it changes itself, before its first row
                hold_for_import(session, [(p.category_id, p.csv) for p in data.parts], workspace_id=workspace)
            answer = _import_parts(session, workspace, data.parts, dry_run=data.dry_run)
            if data.dry_run or not answer.applied:
                raise _KeepNothing(answer)
    except _KeepNothing as kept:
        parts = [
            made.model_copy(update={"category_id": asked.category_id})
            for asked, made in zip(data.parts, kept.answer.parts, strict=True)
        ]
        return CatalogueImportOut(applied=False, parts=parts)
    return answer


def _within_limits(parts: list[ImportPartIn]) -> None:
    """The limits of one import (§3.13) count over all its parts."""
    if sum(len(part.csv) for part in parts) > csv_import.MAX_CHARS:
        raise ValidationFailed([Issue("csv.too_large", ("parts",), {"limit": csv_import.MAX_CHARS})])
    rows = 0
    for index, part in enumerate(parts):
        try:
            rows += len(parse_csv(part.csv)[1])
        except ValueError:
            raise ValidationFailed([Issue("csv.malformed", ("parts", index, "csv"))]) from None
    if rows > csv_import.MAX_ROWS:
        raise ValidationFailed([Issue("csv.too_many_rows", ("parts",), {"limit": csv_import.MAX_ROWS})])


def _import_parts(
    session: SchedulerSession, workspace: uuid.UUID, parts: list[ImportPartIn], *, dry_run: bool
) -> CatalogueImportOut:
    tree: ImportTree | None = None
    clean = True
    answers: list[ImportPartOut] = []
    for index, part in enumerate(parts):
        kind = _category(session, workspace, part, dry_run=dry_run)
        tree = tree or ImportTree(session, workspace)
        try:
            answer = import_resources(
                session,
                csv=part.csv,
                resource_type_id=kind,
                match="external_id",
                workspace_id=workspace,
                tree=tree,
            )
        except ValidationFailed as error:
            raise ValidationFailed(
                [Issue(issue.code, ("parts", index, *issue.path), issue.params) for issue in error.issues]
            ) from None
        if not answer.applied:
            clean = False
            tree = None  # the groups this part made went with it
        answers.append(ImportPartOut(category_id=kind, rows=answer.rows))
    return CatalogueImportOut(applied=clean, parts=answers)


def _category(session: SchedulerSession, workspace: uuid.UUID, part: ImportPartIn, *, dry_run: bool) -> uuid.UUID:
    """The part's category, made when it names a new one: its resource type's id."""
    with session.read() as s:
        if part.category_id is not None:
            return category_row(s, part.category_id).resource_type_id
        new = part.new_category
        assert new is not None  # ImportPartIn takes one of the two
        name_free(s, new.name, workspace, hold=not dry_run)
    with session.as_plugin():
        row = add_category(session, workspace, new.name, new.preset, language=new.language, dry_run=dry_run)
        return row.resource_type_id
