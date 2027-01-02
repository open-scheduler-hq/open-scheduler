"""How the history keeps what changes of the settings did to what an undo brought back (`gantt/missed.py`, M12 spec
§4.6): whatever that was, it's read as it was, and no value stands there twice."""

import json
from typing import Any

from hypothesis import given
from hypothesis import strategies as st

from open_scheduler_products.gantt.missed import Missed, pack, unpack

KEYS = st.sampled_from(["budget", "why", "tools"])
VALUES: Any = st.one_of(st.none(), st.sampled_from([0, 1, 1.5, True, "", "a", "b"]), st.lists(st.sampled_from("abc")))


@st.composite
def _pairs(draw: Any) -> Any:
    """Before and after: the same names in both."""
    sides: tuple[Any, Any] = {}, {}
    for part in draw(st.sets(st.sampled_from(["numbers", "fields"]))):
        for key in draw(st.sets(KEYS, min_size=1)):
            for side in sides:
                side.setdefault(part, {})[key] = draw(VALUES)
    for name in draw(st.sets(st.sampled_from(["status", "progress"]), min_size=0 if sides[0] else 1)):
        for side in sides:
            side[name] = draw(st.sampled_from([None, "todo", "done"] if name == "status" else [None, 0, 40]))
    return sides


CHANGES: Any = st.dictionaries(
    st.sampled_from(["c1", "c2", "c3", "c4"]),
    st.dictionaries(st.sampled_from(["t1", "t2", "t3"]), _pairs(), min_size=1),
)


@given(CHANGES)
def test_what_is_kept_is_read_as_it_was(missed: Missed) -> None:
    kept = json.loads(json.dumps(pack(missed)))
    assert repr(_sorted(unpack(kept))) == repr(_sorted(missed))  # 1, 1.0 and true aren't the same


def _sorted(missed: Any) -> Any:
    return (
        {key: _sorted(missed[key]) for key in sorted(missed)}
        if isinstance(missed, dict)
        else (tuple(_sorted(each) for each in missed) if isinstance(missed, tuple) else missed)
    )


def test_nothing_is_kept_of_nothing() -> None:
    assert pack({}) == {} == unpack({}) and unpack(None) == {}


def test_a_value_stands_there_once_and_what_happens_to_many_is_said_once() -> None:
    def there_and_back(rounds: int) -> str:
        there = {f"task {n}": ({"fields": {"why": f"text {n}"}}, {"fields": {"why": None}}) for n in range(100)}
        back = {id: (new, old) for id, (old, new) in there.items()}
        return json.dumps(pack({f"change {n}": back if n % 2 else there for n in range(2 * rounds)}))

    once, often = there_and_back(1), there_and_back(50)
    assert all(often.count(f'"text {n}"') == 1 for n in range(100))
    assert len(often) - len(once) < 98 * 60
