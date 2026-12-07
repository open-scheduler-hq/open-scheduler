"""Request bodies keep their passwords and codes out of `repr` (part C plan, decision 6): an error report or a debug log
that prints a route's locals on a 500 shows none of them (review I5)."""

import pytest
from pydantic import BaseModel

from open_scheduler_app.api import schemas

SECRET = "s3cret-value-1234"
SECRET_FIELDS = frozenset({"password", "code", "invitation", "current", "new"})


def bodies() -> list[type[BaseModel]]:
    found: list[type[BaseModel]] = []
    for name in schemas.__all__:
        model = getattr(schemas, name)
        if name.endswith("In") and SECRET_FIELDS & set(model.model_fields):
            found.append(model)
    return found


def test_the_bodies_with_a_password_or_a_code() -> None:
    names = {model.__name__ for model in bodies()}
    assert {"SetupIn", "LoginIn", "SignUpIn", "CodeIn", "ResetIn", "PasswordChangeIn"} <= names


@pytest.mark.parametrize("model", bodies(), ids=lambda model: model.__name__)
def test_a_body_shows_no_password_or_code(model: type[BaseModel]) -> None:
    values = {name: SECRET if name in SECRET_FIELDS else "shown" for name in model.model_fields}
    body = model.model_construct(set(values), **values)
    assert SECRET not in repr(body)
    assert SECRET not in str(body)
    assert "shown" in repr(body) or set(values) <= SECRET_FIELDS
