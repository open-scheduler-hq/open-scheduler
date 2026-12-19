"""Reading a CSV file for the import (M10 spec §3.13): comma or semicolon, a byte-order mark, Excel's `sep=` line."""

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
