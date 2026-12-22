"""Writing CSV (M4 spec §11.2): RFC 4180 with CRLF and a UTF-8 byte-order mark, numbers with the decimal mark asked
for, times as `YYYY-MM-DD HH:MM`, and the formula guard on text, so that a spreadsheet reads data and never runs it."""

import csv
import io
import re
import unicodedata
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Literal, TypeAlias
from urllib.parse import quote

__all__ = [
    "CHUNK_ROWS",
    "Cell",
    "CsvOptions",
    "attachment",
    "cell_text",
    "csv_options",
    "encode_rows",
    "guarded",
    "parse_csv",
]

Cell: TypeAlias = str | bool | int | Decimal | date | datetime | None
"""A cell: text, a number, a date, a time (already in the zone it's shown in), or nothing."""

FORMULA_STARTS = ("=", "+", "-", "@", "\t", "\r")
CHUNK_ROWS = 500
_ALWAYS = ('"', "\r", "\n")  # quoted in any cell, as RFC 4180 asks, besides the delimiter
_IN_TEXT = (*_ALWAYS, ",", ";", "\t")  # and in text, what a spreadsheet in another language may split on
_NOT_IN_NAMES = re.compile(r'[\\/:*?"<>|\x00-\x1f\x7f]')


@dataclass(frozen=True, slots=True)
class CsvOptions:
    """How a file is written: `delimiter`; `decimal`, the decimal mark; `guard`, the formula guard on text; `labels`,
    column titles and statuses in the user's language rather than stable keys."""

    delimiter: str = ","
    decimal: str = "."
    guard: bool = True
    labels: bool = True


def csv_options(
    *,
    headers: Literal["labels", "keys"] = "labels",
    delimiter: Literal["comma", "semicolon"] = "comma",
    decimal: Literal["point", "comma"] | None = None,
    guard: bool | None = None,
) -> CsvOptions:
    """The options a request asks for (spec §11.1). Unless asked, `decimal` is `comma` with semicolons, as German
    spreadsheets expect, and `point` with commas; the guard is on with labels and off with keys, for programs."""
    labels = headers == "labels"
    mark = decimal or ("comma" if delimiter == "semicolon" else "point")
    return CsvOptions(
        delimiter=";" if delimiter == "semicolon" else ",",
        decimal="," if mark == "comma" else ".",
        guard=labels if guard is None else guard,
        labels=labels,
    )


def guarded(text: str, options: CsvOptions) -> str:
    """`text` with a leading `'` when the guard is on and a spreadsheet would read it as a formula."""
    return f"'{text}" if options.guard and text.startswith(FORMULA_STARTS) else text


def cell_text(value: Cell, options: CsvOptions) -> str:
    """A cell as text: numbers with the decimal mark and never an exponent, times to the minute, dates as
    `YYYY-MM-DD`, and text guarded. Numbers, dates and times need no guard."""
    if value is None:
        return ""
    if isinstance(value, bool):  # an int to Python, but not a number in a sheet
        return "true" if value else "false"
    if isinstance(value, datetime):
        return value.replace(tzinfo=None).isoformat(sep=" ", timespec="minutes")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, int):
        return str(value)
    if isinstance(value, Decimal):
        return format(value, "f").replace(".", options.decimal)
    return guarded(value, options)


def encode_rows(header: Sequence[str], rows: Iterable[Sequence[Cell]], options: CsvOptions) -> Iterator[bytes]:
    """The file in UTF-8: a byte-order mark, the column titles (text, so guarded too), then the rows, with CRLF and
    quotes where RFC 4180 needs them, and around text holding a `,`, `;` or tab whatever the delimiter
    (`_record`), in chunks of `CHUNK_ROWS` rows."""
    buffer = io.StringIO()
    buffer.write("﻿")
    buffer.write(_record([(guarded(title, options), True) for title in header], options.delimiter))
    pending = 0
    for row in rows:
        buffer.write(_record([(cell_text(cell, options), isinstance(cell, str)) for cell in row], options.delimiter))
        pending += 1
        if pending == CHUNK_ROWS:
            yield _take(buffer)
            pending = 0
    if pending or buffer.tell():
        yield _take(buffer)


def attachment(filename: str) -> str:
    """`Content-Disposition` for a download (RFC 6266): `filename` in ASCII for clients that know no more, and
    `filename*` with the whole name. Characters a file name or a header can't hold become `_`."""
    name = _NOT_IN_NAMES.sub("_", filename)
    ascii_name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    return f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(name, safe='')}"


_SEP_LINE = re.compile(r"^sep=([,;])\r?\n")


def parse_csv(text: str) -> tuple[list[str], list[list[str]]]:
    """A file to import (M10 spec §3.13): its header and its rows, as text. The delimiter is the one Excel's `sep=`
    first line names, else whichever of `,` and `;` the header has more of outside quotes (`,` on a tie). A
    byte-order mark and blank rows at the end are dropped. `ValueError("csv.malformed")` for an empty file, an
    unclosed quote or a NUL."""
    text = text.removeprefix("\ufeff")
    if "\x00" in text:
        raise ValueError("csv.malformed")
    delimiter = ","
    if found := _SEP_LINE.match(text):
        delimiter, text = found.group(1), text[found.end() :]
    else:
        delimiter = ";" if _outside_quotes(text, ";") > _outside_quotes(text, ",") else ","
    try:
        rows = list(csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True))
    except csv.Error:
        raise ValueError("csv.malformed") from None
    while rows and not any(cell.strip() for cell in rows[-1]):
        rows.pop()
    if not rows:
        raise ValueError("csv.malformed")
    return rows[0], rows[1:]


def _outside_quotes(text: str, mark: str) -> int:
    """How often `mark` appears in the first record of `text`, outside double quotes."""
    count, quoted = 0, False
    for character in text:
        if character == '"':
            quoted = not quoted
        elif not quoted and character in "\r\n":
            break
        elif not quoted and character == mark:
            count += 1
    return count


def _record(cells: Sequence[tuple[str, bool]], delimiter: str) -> str:
    """One record and its CRLF, as `csv.writer` writes it (a lone empty cell as `""`, so it isn't a blank line), but
    each cell `(text, is_text)` is quoted when it holds a quote, a line break or the delimiter, and text also when it
    holds `,`, `;` or a tab: a spreadsheet in another language splits on its own delimiter, and would start a cell at
    the `=` of `x,=cmd…` in a `;` file, which the guard at the text's start doesn't see. A number's decimal comma in a
    `;` file stays unquoted, as German spreadsheets read it."""
    if len(cells) == 1 and cells[0][0] == "":
        return '""\r\n'
    fields: list[str] = []
    for text, is_text in cells:
        quoted = delimiter in text or any(mark in text for mark in (_IN_TEXT if is_text else _ALWAYS))
        fields.append('"' + text.replace('"', '""') + '"' if quoted else text)
    return delimiter.join(fields) + "\r\n"


def _take(buffer: io.StringIO) -> bytes:
    data = buffer.getvalue().encode()
    buffer.seek(0)
    buffer.truncate()
    return data
