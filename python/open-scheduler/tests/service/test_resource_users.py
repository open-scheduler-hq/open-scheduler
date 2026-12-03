"""Resources that are users (M3 spec §2.1): `user_id`, unique per tenant, and finding a user's row."""

import pytest
from pydantic import ValidationError

from open_scheduler.errors import SchedulerError
from open_scheduler.schemas import ResourceIn, ResourcePatch
from open_scheduler.service import SchedulerSession

from .build import resource, resource_type


def test_a_resource_is_nobody_until_linked(s: SchedulerSession) -> None:
    microscope = resource(s, "Microscope")
    assert microscope.user_id is None
    assert s.resources.get(microscope.id).user_id is None


def test_link_change_and_clear_the_user(s: SchedulerSession) -> None:
    person = resource_type(s, "Person")
    bob = resource(s, "Bob", type_=person, user_id="bob")
    assert bob.user_id == "bob"
    assert s.resources.update(bob.id, ResourcePatch(user_id="robert")).user_id == "robert"
    assert s.resources.get(bob.id).user_id == "robert"
    assert s.resources.update(bob.id, ResourcePatch(user_id=None)).user_id is None
    assert s.resources.update(bob.id, ResourcePatch(name="Bob B.")).user_id is None  # untouched when not sent


def test_a_user_is_at_most_one_resource(s: SchedulerSession) -> None:
    person = resource_type(s, "Person")
    resource(s, "Bob", type_=person, user_id="bob")
    with pytest.raises(SchedulerError) as created:
        resource(s, "Bob again", type_=person, user_id="bob")
    assert (created.value.status, created.value.code, created.value.params) == (
        409,
        "resource.user_id_taken",
        {"user_id": "bob"},
    )
    alice = resource(s, "Alice", type_=person, user_id="alice")
    with pytest.raises(SchedulerError) as updated:
        s.resources.update(alice.id, ResourcePatch(user_id="bob"))
    assert (updated.value.status, updated.value.code) == (409, "resource.user_id_taken")
    assert s.resources.update(alice.id, ResourcePatch(user_id="alice")).user_id == "alice"  # its own: fine


def test_find_a_users_row(s: SchedulerSession) -> None:
    person = resource_type(s, "Person")
    bob = resource(s, "Bob", type_=person, user_id="bob")
    resource(s, "Alice", type_=person, user_id="alice")
    resource(s, "Microscope")
    assert [r.id for r in s.resources.list(user_id="bob").items] == [bob.id]
    assert s.resources.list(user_id="nobody").items == []


@pytest.mark.parametrize("user_id", ["", "x" * 256])
def test_a_user_id_has_one_to_255_characters(user_id: str) -> None:
    for fine in ("b", "x" * 255):
        assert ResourcePatch.model_validate({"user_id": fine}).user_id == fine
    with pytest.raises(ValidationError):
        ResourceIn.model_validate(
            {"resource_type_id": "00000000-0000-0000-0000-000000000001", "name": "Bob", "user_id": user_id}
        )
    with pytest.raises(ValidationError):
        ResourcePatch.model_validate({"user_id": user_id})
