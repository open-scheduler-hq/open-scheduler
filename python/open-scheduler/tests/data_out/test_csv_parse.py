"""Reading a CSV file for the import (M10 spec §3.13): comma or semicolon, a byte-order mark, Excel's `sep=` line."""

import json
from pathlib import Path
from typing import Any

import pytest

from open_scheduler.data_out.csv_format import parse_csv


def test_a_comma_file() -> None:
    assert parse_csv("a,b\r\n1,2\r\n3,4\r\n") == (["a", "b"], [["1", "2"], ["3", "4"]])


def test_a_semicolon_file_with_a_byte_order_mark() -> None:
    assert parse_csv("﻿a;b\n1,5;2\n") == (["a", "b"], [["1,5", "2"]])


def test_a_quoted_semicolon_doesnt_choose_the_delimiter() -> None:
    assert parse_csv('a,"b;c"\n1,2\n') == (["a", "b;c"], [["1", "2"]])


def test_excels_sep_line_chooses_the_delimiter() -> None:
    assert parse_csv("sep=;\na,b;c\n1;2\n") == (["a,b", "c"], [["1", "2"]])


def test_blank_rows_at_the_end_are_dropped_and_a_newline_in_quotes_kept() -> None:
    assert parse_csv('a,b\n"x\ny",2\n\n\n') == (["a", "b"], [["x\ny", "2"]])


@pytest.mark.parametrize("text", ['a,b\n"open,2\n', "a,b\n1\x00,2\n", ""])
def test_a_malformed_file_is_refused(text: str) -> None:
    with pytest.raises(ValueError, match=r"csv\.malformed"):
        parse_csv(text)


CASES = json.loads((Path(__file__).parent / "csv_cases.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES, ids=[repr(case["text"])[:40] for case in CASES])
def test_parse_csv_cases(case: dict[str, Any]) -> None:
    """The cases the web's reader is held to as well (`js/app-web/test/people-csv.test.ts`): both read a file alike."""
    if case.get("malformed"):
        with pytest.raises(ValueError, match=r"csv\.malformed"):
            parse_csv(case["text"])
    else:
        assert parse_csv(case["text"]) == (case["header"], case["rows"])
