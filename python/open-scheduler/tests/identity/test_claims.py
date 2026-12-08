"""`claim_value`: how a claim is read by name or path (M6 spec §2.3), public for hosts (M7 part E, Task 1)."""

from open_scheduler.identity import claim_value


def test_a_claim_by_its_exact_name() -> None:
    assert claim_value({"groups": ["a"]}, "groups") == ["a"]


def test_a_dotted_path_into_nested_objects() -> None:
    assert claim_value({"a": {"b": ["x"]}}, "a.b") == ["x"]


def test_an_exact_name_holding_a_dot_wins_over_the_path() -> None:
    assert claim_value({"a.b": 1, "a": {"b": 2}}, "a.b") == 1


def test_none_through_a_value_that_isnt_an_object() -> None:
    assert claim_value({"a": ["b"]}, "a.b") is None
    assert claim_value({"a": "b"}, "a.b") is None


def test_none_for_a_missing_claim() -> None:
    assert claim_value({}, "groups") is None
    assert claim_value({"a": {}}, "a.b") is None
