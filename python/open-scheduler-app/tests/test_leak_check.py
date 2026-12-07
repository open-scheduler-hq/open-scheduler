"""The log-leak check itself (Review Focus 5): it reads a record's exception and stack too, where a failed
statement's values would be (review I4)."""

import logging
import sys

from .conftest import Secrets


def test_the_leak_check_reads_a_records_exception() -> None:
    recorded = Secrets()
    recorded.secret("hunter2hunter2")
    try:
        raise RuntimeError("insert failed [parameters: {'password_hash': 'hunter2hunter2'}]")
    except RuntimeError:
        record = logging.LogRecord("app", logging.ERROR, __file__, 1, "a request failed", None, sys.exc_info())
    assert recorded.leaks_in([record]) != []


def test_the_leak_check_lets_a_clean_record_pass() -> None:
    recorded = Secrets()
    recorded.secret("hunter2hunter2")
    record = logging.LogRecord("app", logging.INFO, __file__, 1, "signed in from %s", ("192.0.2.7",), None)
    assert recorded.leaks_in([record]) == []
