"""Which of a text's languages a reader gets."""

from open_scheduler.engine.texts import best_tag


def test_the_longest_matching_tag_then_english() -> None:
    assert best_tag(["en", "de", "de-AT"], "de-AT") == "de-AT"
    assert best_tag(["en", "de", "de_AT"], "de-at-x") == "de_AT"
    assert best_tag(["en", "de"], "de-CH") == "de"
    assert best_tag(["de", "en"], "fr") == "en"
    assert best_tag(["de", "it"], "fr") is None
    assert best_tag([], "en") is None
