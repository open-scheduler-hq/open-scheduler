from open_scheduler.ids import uuid7


def test_uuid7_has_version_7_and_rfc_variant() -> None:
    value = uuid7()
    assert value.version == 7
    assert value.variant == "specified in RFC 4122"


def test_uuid7_values_are_unique_and_sort_by_creation() -> None:
    values = [uuid7() for _ in range(2000)]
    assert len(set(values)) == len(values)
    assert values == sorted(values)
