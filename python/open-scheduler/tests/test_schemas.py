"""Every input model refuses what the databases can't store: NUL characters, numbers JSON doesn't allow (NaN,
Infinity) and timestamps whose offset takes them out of the years 1–9999 in UTC. The test walks every field of every
input model, so a field added later is covered as soon as it exists (spec §5.6: such input is a 422, never a 500).
"""

import math
import types
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Union, get_args, get_origin

import pytest
from pydantic import BaseModel, ValidationError

from open_scheduler import schemas
from open_scheduler.engine.fields import FieldDef

TEXT: list[Any] = ["Lab\u0000"]
TIME: list[Any] = ["0001-01-01T00:00:00+01:00", "9999-12-31T23:59:59-01:00"]
NUMBER: list[Any] = [math.nan, math.inf, -math.inf]
JSON: list[Any] = [
    {"note": "a\u0000b"},
    {"no\u0000te": 1},
    {"deep": [{"note": "\u0000"}]},
    {"x": math.nan},
    {"x": [math.inf]},
    {"x": {"y": -math.inf}},
]
FIELD_DEFS: list[Any] = [
    [{"key": "note", "label": "No\u0000te", "type": "text"}],
    [{"key": "size", "label": "Size", "type": "select", "options": [{"value": "s", "label": "S\u0000"}]}],
]
INPUTS: list[type[BaseModel]] = [getattr(schemas, n) for n in schemas.__all__ if n.endswith(("In", "Patch"))]


def base_type(annotation: Any) -> Any:
    """The type under `Annotated[...]` and `| None`."""
    while True:
        origin = get_origin(annotation)
        if origin is Annotated:
            annotation = get_args(annotation)[0]
        elif origin in (Union, types.UnionType):
            [annotation] = [arg for arg in get_args(annotation) if arg is not type(None)]
        else:
            return annotation


def hostile(annotation: Any) -> list[Any]:
    base = base_type(annotation)
    origin = get_origin(base) or base
    if origin is list:
        return FIELD_DEFS if get_args(base) == (FieldDef,) else []
    kinds: dict[Any, list[Any]] = {str: TEXT, datetime: TIME, Decimal: NUMBER, dict: JSON}
    return kinds.get(origin, [])


CASES = [
    (model, name, value)
    for model in INPUTS
    for name, info in model.model_fields.items()
    for value in hostile(info.annotation)
]


def test_the_cases_reach_every_kind_of_input() -> None:
    reached = {(model.__name__, name) for model, name, _ in CASES}
    assert {
        ("WorkspaceIn", "name"),
        ("WorkspacePatch", "metadata"),
        ("ResourceTypeIn", "field_defs"),
        ("ResourceIn", "fields"),
        ("NodeIn", "label"),
        ("BookingTypePatch", "default_amount"),
        ("AllocationIn", "amount"),
        ("BookingIn", "start"),
        ("BookingPatch", "external_id"),
    } <= reached


@pytest.mark.parametrize(
    ("model", "name", "value"), CASES, ids=[f"{m.__name__}.{n}-{i}" for i, (m, n, _) in enumerate(CASES)]
)
def test_every_input_refuses_what_the_databases_cant_store(model: type[BaseModel], name: str, value: Any) -> None:
    with pytest.raises(ValidationError) as error:
        model.model_validate({name: value})
    assert [e["type"] for e in error.value.errors() if e["loc"][:1] == (name,)], error.value.errors()
