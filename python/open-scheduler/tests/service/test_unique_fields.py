"""`unique` fields (M10 spec §3.4): values unique among the type's resources; empty values don't count; text compares
ignoring case; the refusal names the field only."""

import pytest

from open_scheduler.engine.fields import FieldDef, FieldOption
from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import ResourcePatch, ResourceTypePatch
from open_scheduler.service import SchedulerSession

from .build import problems, resource, resource_type

EMAIL = FieldDef(key="email", label="E-mail", type="text", unique=True)
CODE = FieldDef(key="code", label="Code", type="select", unique=True, options=[FieldOption(value="A", label="A")])


def test_two_resources_of_a_type_never_share_a_value(s: SchedulerSession) -> None:
    member = resource_type(s, "Member", field_defs=[EMAIL, CODE])
    resource(s, "Ann", type_=member, fields={"email": "ann@example.org", "code": "A"})
    with pytest.raises(ValidationFailed) as refused:
        resource(s, "Ann 2", type_=member, fields={"email": "ANN@example.org", "code": "A"})
    assert problems(refused.value) == [
        ("field.not_unique", ("fields", "email"), {"key": "email"}),
        ("field.not_unique", ("fields", "code"), {"key": "code"}),
    ]
    resource(s, "Ben", type_=member)  # no value: no clash
    resource(s, "Cy", type_=member, fields={"email": ""})
    resource(s, "Di", type_=member, fields={"email": ""})
    other = resource_type(s, "Other", field_defs=[EMAIL])
    resource(s, "Ann elsewhere", type_=other, fields={"email": "ann@example.org"})  # per type


def test_a_resource_keeps_its_own_value_and_a_move_is_checked(s: SchedulerSession) -> None:
    member = resource_type(s, "Member", field_defs=[EMAIL])
    plain = resource_type(s, "Plain", field_defs=[FieldDef(key="email", label="E-mail", type="text")])
    ann = resource(s, "Ann", type_=member, fields={"email": "ann@example.org"})
    s.resources.update(ann.id, ResourcePatch(name="Ann B.", fields={"email": "ann@example.org"}))
    twin = resource(s, "Twin", type_=plain, fields={"email": "ann@example.org"})
    with pytest.raises(ValidationFailed) as refused:
        s.resources.update(twin.id, ResourcePatch(resource_type_id=member.id))
    assert [p[0] for p in problems(refused.value)] == ["field.not_unique"]


def test_a_field_made_unique_while_values_repeat_is_refused(s: SchedulerSession) -> None:
    plain = resource_type(s, "Member", field_defs=[FieldDef(key="email", label="E-mail", type="text")])
    resource(s, "Ann", type_=plain, fields={"email": "a@example.org"})
    resource(s, "Ann 2", type_=plain, fields={"email": "A@example.org"})
    resource(s, "Ben", type_=plain, fields={"email": ""})
    resource(s, "Cy", type_=plain, fields={"email": ""})
    with pytest.raises(ValidationFailed) as refused:
        s.resource_types.update(plain.id, ResourceTypePatch(field_defs=[EMAIL]))
    assert problems(refused.value) == [("field.not_unique", ("field_defs", 0, "unique"), {"key": "email"})]


def test_a_field_made_unique_without_repeats_is_kept(s: SchedulerSession) -> None:
    plain = resource_type(s, "Member", field_defs=[FieldDef(key="email", label="E-mail", type="text")])
    resource(s, "Ann", type_=plain, fields={"email": "a@example.org"})
    resource(s, "Ben", type_=plain, fields={"email": ""})
    resource(s, "Cy", type_=plain, fields={"email": ""})
    resource(s, "Di", type_=plain)
    assert s.resource_types.update(plain.id, ResourceTypePatch(field_defs=[EMAIL])).field_defs[0].unique
