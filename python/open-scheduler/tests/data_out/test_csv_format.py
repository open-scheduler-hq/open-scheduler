"""Writing CSV (M4 spec §11.2): RFC 4180 with a byte-order mark and CRLF, numbers and times as spreadsheets read them,
and the formula guard on text."""

import csv
import io
from collections.abc import Sequence
from datetime import UTC, date, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

import pytest
from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.data_out.csv_format import (
    FORMULA_STARTS,
    Cell,
    CsvOptions,
    attachment,
    cell_text,
    csv_options,
    encode_rows,
)

PLAIN = CsvOptions(guard=False)


def written(header: Sequence[str], rows: Sequence[Sequence[Cell]], options: CsvOptions = PLAIN) -> bytes:
    return b"".join(encode_rows(header, rows, options))


def parsed(data: bytes, delimiter: str = ",") -> list[list[str]]:
    assert data.startswith(b"\xef\xbb\xbf")
    return list(csv.reader(io.StringIO(data[3:].decode(), newline=""), delimiter=delimiter))


def test_cells_with_quotes_delimiters_and_line_breaks_read_back_as_written() -> None:
    rows = [
        ['Say "hi"', "a,b", "one\ntwo"],
        ["carriage\rreturn", "windows\r\nline", "Übung ✓ 日本"],
        ["", " spaces ", "x;y"],
    ]
    assert parsed(written(["a", "b", "c"], rows)) == [["a", "b", "c"], *rows]


def test_the_file_starts_with_a_byte_order_mark_and_every_record_ends_with_crlf() -> None:
    data = written(["name", "note"], [["Alice", "one\ntwo"], ["Bob", "plain"]])
    assert data.startswith("﻿".encode())
    assert data[3:] == b'name,note\r\nAlice,"one\ntwo"\r\nBob,plain\r\n'


def test_semicolons_delimit_and_commas_mark_decimals() -> None:
    options = csv_options(delimiter="semicolon")
    data = written(["hours", "note"], [[Decimal("7.5"), "a;b"], [Decimal("-0.5"), "c d"]], options)
    assert data[3:] == b'hours;note\r\n7,5;"a;b"\r\n-0,5;c d\r\n'


PROBE = "x,=cmd|'/C calc'!A0,"


@pytest.mark.parametrize("delimiter", [",", ";"])
def test_text_with_a_comma_semicolon_or_tab_is_quoted_whatever_the_delimiter(delimiter: str) -> None:
    """A spreadsheet in another language splits on its own delimiter: unquoted, `x,=cmd…` in a `;` file would start
    a cell at `=`, which the guard at the text's start doesn't see."""
    options = CsvOptions(delimiter=delimiter, decimal=",", guard=True)
    rows: list[list[Cell]] = [[PROBE, "a@x.example"], ["x;=cmd|'/C calc'!A0;", "y"], ["x\t=1+1", "z"]]
    data = written(["Person", "E-Mail"], rows, options)
    lines = data[3:].decode().split("\r\n")
    assert lines[1:4] == [
        f'"{PROBE}"{delimiter}a@x.example',
        f"\"x;=cmd|'/C calc'!A0;\"{delimiter}y",
        f'"x\t=1+1"{delimiter}z',
    ]
    assert parsed(data, delimiter)[1:] == rows
    for other in {",", ";", "\t"} - {delimiter}:  # each first cell read whole
        assert not [row[0] for row in parsed(data, other) if row and row[0].startswith(FORMULA_STARTS)]


def test_a_numbers_decimal_comma_is_quoted_only_in_a_comma_file() -> None:
    assert written(["n"], [[Decimal("12.5")]], CsvOptions(delimiter=";", decimal=","))[3:] == b"n\r\n12,5\r\n"
    assert written(["n"], [[Decimal("12.5")]], CsvOptions(delimiter=",", decimal=","))[3:] == b'n\r\n"12,5"\r\n'


@pytest.mark.parametrize("text", ["=1+1", "+49 9131", "-5", "@SUM(A1)", "\tx", "\rx"])
def test_text_that_a_spreadsheet_would_run_gets_a_leading_quote(text: str) -> None:
    assert cell_text(text, CsvOptions(guard=True)) == f"'{text}"
    assert cell_text(text, CsvOptions(guard=False)) == text


def test_the_guard_leaves_other_text_numbers_and_times_alone() -> None:
    on = CsvOptions(guard=True)
    assert cell_text("Alice", on) == "Alice"
    assert cell_text("a=b", on) == "a=b"
    assert cell_text(-3, on) == "-3"
    assert cell_text(Decimal("-0.5"), on) == "-0.5"
    assert cell_text(date(2026, 12, 1), on) == "2026-12-01"
    assert cell_text(None, on) == ""
    assert cell_text("", on) == ""


def test_column_titles_are_text_too() -> None:
    data = written(["=HYPERLINK(1)"], [["x"]], CsvOptions(guard=True))
    assert parsed(data)[0] == ["'=HYPERLINK(1)"]


def test_numbers_use_the_decimal_mark_and_no_exponent() -> None:
    comma = CsvOptions(decimal=",")
    assert cell_text(Decimal("7.5"), comma) == "7,5"
    assert cell_text(Decimal("1E-7"), PLAIN) == "0.0000001"
    assert cell_text(Decimal("2.50"), PLAIN) == "2.50"
    assert cell_text(12, comma) == "12"
    assert cell_text(True, PLAIN) == "true"
    assert cell_text(False, PLAIN) == "false"


def test_times_are_written_in_their_own_zone_to_the_minute() -> None:
    berlin = datetime(2026, 12, 1, 9, 30, 45, tzinfo=ZoneInfo("Europe/Berlin"))
    assert cell_text(berlin, PLAIN) == "2026-12-01 09:30"
    assert cell_text(datetime(999, 1, 2, 3, 4, tzinfo=UTC), PLAIN) == "0999-01-02 03:04"
    assert cell_text(date(999, 1, 2), PLAIN) == "0999-01-02"


def test_options_follow_the_headers_and_the_delimiter() -> None:
    assert csv_options() == CsvOptions(delimiter=",", decimal=".", guard=True, labels=True)
    assert csv_options(delimiter="semicolon") == CsvOptions(delimiter=";", decimal=",", guard=True, labels=True)
    assert csv_options(delimiter="semicolon", decimal="point").decimal == "."
    assert csv_options(decimal="comma").decimal == ","
    assert csv_options(headers="keys") == CsvOptions(delimiter=",", decimal=".", guard=False, labels=False)
    assert csv_options(headers="keys", guard=True).guard is True
    assert csv_options(guard=False).guard is False


def test_an_attachment_has_an_ascii_name_and_the_full_one() -> None:
    assert attachment("Urlaub Übersicht 2026.csv") == (
        "attachment; filename=\"Urlaub Ubersicht 2026.csv\"; filename*=UTF-8''Urlaub%20%C3%9Cbersicht%202026.csv"
    )


def test_an_attachment_name_loses_what_a_file_name_or_a_header_cant_hold() -> None:
    header = attachment('Lab/A: "new"\r\nX-Evil: 1 bookings.csv')
    assert "\r" not in header and "\n" not in header
    assert header.startswith('attachment; filename="Lab_A_ _new___X-Evil_ 1 bookings.csv"; ')
    assert header.endswith("filename*=UTF-8''Lab_A_%20_new___X-Evil_%201%20bookings.csv")


def test_rows_arrive_in_chunks() -> None:
    chunks = list(encode_rows(["n"], ([n] for n in range(5000)), PLAIN))
    assert len(chunks) > 2
    assert parsed(b"".join(chunks))[-1] == ["4999"]


TEXT = st.text(st.characters(exclude_characters="\x00", exclude_categories=("Cs",)), max_size=20)


@given(st.lists(st.lists(TEXT, min_size=3, max_size=3), max_size=5), st.sampled_from([",", ";"]))
def test_any_text_reads_back_as_written(rows: list[list[str]], delimiter: str) -> None:
    data = written(["a", "b", "c"], rows, CsvOptions(delimiter=delimiter, guard=False))
    assert parsed(data, delimiter) == [["a", "b", "c"], *rows]
