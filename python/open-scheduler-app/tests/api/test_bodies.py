"""Request bodies keep their passwords and codes out of `repr` (part C plan, decision 6), and so do answers that hold a
secret (part D): an error report or a debug log that prints a route's locals on a 500 shows none of them (review I5).
No text a body or a query carries may hold a NUL, which PostgreSQL refuses with a 500 (part C's M2; part D plan,
decision 24)."""

from typing import Any

import pytest
from pydantic import BaseModel, ValidationError

from open_scheduler_app.api import schemas

from .conftest import World, problem

SECRET = "s3cret-value-1234"
SECRET_FIELDS = frozenset({"password", "code", "invitation", "current", "new", "totp_code", "recovery_code"})
SECRET_ANSWERS = frozenset({"secret", "uri", "qr_svg", "recovery_codes", "token", "link"})


def models(suffix: str, fields: frozenset[str]) -> list[type[BaseModel]]:
    found: list[type[BaseModel]] = []
    for name in schemas.__all__:
        model = getattr(schemas, name)
        if name.endswith(suffix) and fields & set(model.model_fields):
            found.append(model)
    return found


def bodies() -> list[type[BaseModel]]:
    return [getattr(schemas, name) for name in schemas.__all__ if name.endswith("In")]


def test_the_bodies_with_a_password_or_a_code() -> None:
    names = {model.__name__ for model in models("In", SECRET_FIELDS)}
    assert {"SetupIn", "LoginIn", "SignUpIn", "CodeIn", "ResetIn", "PasswordChangeIn"} <= names
    assert {"SecondFactorIn", "ConfirmIn", "TotpCodeIn"} <= names
    assert {model.__name__ for model in models("Out", SECRET_ANSWERS)} >= {
        "EnrollmentOut",
        "RecoveryCodesOut",
        "TokenCreatedOut",
        "LinkOut",
    }


@pytest.mark.parametrize("model", models("In", SECRET_FIELDS), ids=lambda model: model.__name__)
def test_a_body_shows_no_password_or_code(model: type[BaseModel]) -> None:
    values = {name: SECRET if name in SECRET_FIELDS else "shown" for name in model.model_fields}
    body = model.model_construct(set(values), **values)
    assert SECRET not in repr(body)
    assert SECRET not in str(body)
    assert "shown" in repr(body) or set(values) <= SECRET_FIELDS


@pytest.mark.parametrize("model", models("Out", SECRET_ANSWERS), ids=lambda model: model.__name__)
def test_an_answer_shows_no_secret(model: type[BaseModel]) -> None:
    values: dict[str, Any] = {
        name: ([SECRET] if name == "recovery_codes" else SECRET) if name in SECRET_ANSWERS else "shown"
        for name in model.model_fields
    }
    answer = model.model_construct(set(values), **values)
    assert SECRET not in repr(answer) and SECRET not in str(answer)


@pytest.mark.parametrize("model", bodies(), ids=lambda model: model.__name__)
def test_no_field_of_a_body_takes_a_nul(model: type[BaseModel]) -> None:
    for name in model.model_fields:
        with pytest.raises(ValidationError) as raised:
            model.model_validate({name: "a\x00b@x.example"})
        assert any(error["loc"][:1] == (name,) for error in raised.value.errors()), (model.__name__, name)


def test_a_nul_in_a_query_is_422(world: World) -> None:
    alice = world.user("alice@x.example")
    organization = world.organization("Acme", alice)
    session = world.sign_in(alice, organization)
    response = world.call("GET", "/api/app/v1/organization/people?q=a%00b", session=session)
    problem(response, 422, "validation_failed")
