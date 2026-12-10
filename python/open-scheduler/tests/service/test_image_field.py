"""The `image` field (M8 spec §6.1; part E plan decisions 11–14): resource types only, never required, a shape of its
own; its value names a file of the tenant, checked when it changes; templates drop a picture they can't find."""

import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import Unsupported, ValidationFailed
from open_scheduler.files import LocalFiles
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    BookingTypeIn,
    FileOut,
    ResourcePatch,
    ResourceTypePatch,
    TemplateApplyIn,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import File

from ..pictures import png
from .build import problems, resource, resource_type, workspace
from .conftest import ALICE


def photo(key: str = "photo", **kw: Any) -> FieldDef:
    return FieldDef(key=key, label=key.title(), type=FieldType.IMAGE, **kw)


def text(key: str = "photo") -> FieldDef:
    return FieldDef(key=key, label=key.title(), type=FieldType.TEXT)


@pytest.fixture
def scheduler(db: Database, tmp_path: Path) -> Scheduler:
    return Scheduler(db, load_entry_points=False, files=LocalFiles(tmp_path / "files"))


@pytest.fixture
def other(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("globex", User(id="bob")) as session:
        yield session


def picture(s: SchedulerSession) -> FileOut:
    return s.files.create(png())


# --- defining it --------------------------------------------------------------------------------------------------


def test_a_resource_type_defines_an_image_field(s: SchedulerSession) -> None:
    kind = resource_type(s, "Microscope", field_defs=[photo()])
    assert kind.field_defs[0].type == "image"


def test_a_booking_type_cant(s: SchedulerSession) -> None:
    ws = workspace(s)
    with pytest.raises(ValidationFailed) as error:
        s.booking_types.create(BookingTypeIn(workspace_id=ws.id, name="Loan", field_defs=[photo()]))
    assert problems(error.value) == [("field.type_not_allowed", ("field_defs", 0, "type"), {"key": "photo"})]


def test_an_image_field_cant_be_required(s: SchedulerSession) -> None:
    with pytest.raises(ValidationFailed) as error:
        resource_type(s, "Microscope", field_defs=[photo(required=True)])
    assert problems(error.value) == [("field.image_required", ("field_defs", 0, "required"), {"key": "photo"})]


def test_without_a_store_an_image_field_is_501(db: Database) -> None:
    with Scheduler(db, load_entry_points=False).session("acme", ALICE) as s:
        with pytest.raises(Unsupported) as error:
            resource_type(s, "Microscope", field_defs=[photo()])
        assert error.value.code == "files.unsupported"
        kind = resource_type(s, "Room", field_defs=[text()])
        with pytest.raises(Unsupported):
            s.resource_types.update(kind.id, ResourceTypePatch(field_defs=[text(), photo("picture")]))


@pytest.mark.parametrize(
    ("first", "then"), [(text(), photo()), (photo(), text())], ids=["text to image", "image to text"]
)
def test_changing_to_or_from_image_under_values_is_a_shape_change(
    s: SchedulerSession, first: FieldDef, then: FieldDef
) -> None:
    kind = resource_type(s, "Microscope", field_defs=[first])
    value = str(picture(s).id)
    resource(s, "Scope 1", type_=kind, fields={"photo": value})
    with pytest.raises(ValidationFailed) as error:
        s.resource_types.update(kind.id, ResourceTypePatch(field_defs=[then]))
    assert problems(error.value) == [("field.shape_change", ("field_defs", 0, "type"), {"key": "photo"})]


# --- values -------------------------------------------------------------------------------------------------------


def test_a_resource_names_its_tenants_file(s: SchedulerSession) -> None:
    kind = resource_type(s, "Microscope", field_defs=[photo()])
    made = picture(s)
    scope = resource(s, "Scope 1", type_=kind, fields={"photo": str(made.id)})
    assert scope.fields == {"photo": str(made.id)}


@pytest.mark.parametrize("whose", ["another tenant's", "nobody's"])
def test_a_file_the_tenant_hasnt_is_refused(s: SchedulerSession, other: SchedulerSession, whose: str) -> None:
    kind = resource_type(s, "Microscope", field_defs=[photo()])
    named = str(picture(other).id if whose == "another tenant's" else uuid.uuid4())
    with pytest.raises(ValidationFailed) as error:
        resource(s, "Scope 1", type_=kind, fields={"photo": named})
    assert problems(error.value) == [("field.file_not_found", ("fields", "photo"), {"id": named})]


def test_a_value_that_isnt_a_file_id_is_the_wrong_type(s: SchedulerSession) -> None:
    kind = resource_type(s, "Microscope", field_defs=[photo()])
    for value in ("scope.png", 7, {"id": "x"}):
        with pytest.raises(ValidationFailed) as error:
            resource(s, "Scope 1", type_=kind, fields={"photo": value})
        assert problems(error.value) == [("field.invalid_type", ("fields", "photo"), {"expected": "image"})]


def test_an_update_that_keeps_the_picture_doesnt_check_it_again(s: SchedulerSession, db: Database) -> None:
    kind = resource_type(s, "Microscope", field_defs=[photo(), text("serial")])
    made = picture(s)
    scope = resource(s, "Scope 1", type_=kind, fields={"photo": str(made.id)})
    with db.session("acme") as raw:  # gone, as if a host removed the row by hand
        raw.delete(raw.get(File, made.id))
        raw.commit()
    kept = s.resources.update(scope.id, ResourcePatch(fields={"photo": str(made.id), "serial": "A1"}))
    assert kept.fields == {"photo": str(made.id), "serial": "A1"}
    assert s.resources.update(scope.id, ResourcePatch(name="Scope one")).name == "Scope one"
    with pytest.raises(ValidationFailed):
        s.resources.update(scope.id, ResourcePatch(fields={"photo": str(uuid.uuid4())}))
    assert s.resources.update(scope.id, ResourcePatch(fields={"serial": "A1"})).fields == {"serial": "A1"}


# --- templates ----------------------------------------------------------------------------------------------------


def _template(photo_id: str) -> dict[str, Any]:
    return {
        "format": 1,
        "name": "Lab",
        "workspace": {"name": "Lab"},
        "resource_types": [
            {"ref": "scope", "name": "Microscope", "field_defs": [{"key": "photo", "label": "Photo", "type": "image"}]}
        ],
        "resources": [{"ref": "s1", "type": {"$ref": "scope"}, "name": "Scope 1", "fields": {"photo": photo_id}}],
        "tree": [{"ref": "n1", "resource": {"$ref": "s1"}}],
    }


def test_a_template_drops_a_picture_it_cant_find_and_warns(s: SchedulerSession) -> None:
    missing = str(uuid.uuid4())
    applied = s.templates.apply(TemplateApplyIn(template=_template(missing)))
    made = [r for r in s.resources.list().items if r.name == "Scope 1"]
    assert len(made) == 1 and made[0].fields == {}
    warnings = [(w.path, w.code, w.params, w.left_out) for w in applied.warnings]
    path = ["template", "resources", 0, "fields", "photo"]
    assert warnings == [(path, "template.image_dropped", {"id": missing}, False)]


def test_a_template_keeps_a_picture_of_the_tenant_and_export_keeps_its_id(s: SchedulerSession) -> None:
    made = str(picture(s).id)
    applied = s.templates.apply(TemplateApplyIn(template=_template(made)))
    assert applied.warnings == []
    exported = s.templates.export(applied.workspace.id, resources=True)
    assert [r["fields"] for r in exported["resources"]] == [{"photo": made}]
