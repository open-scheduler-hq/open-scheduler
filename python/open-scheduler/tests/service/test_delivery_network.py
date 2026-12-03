"""The network side of deliveries (M3 spec §7.5, §7.6): which addresses are global, IPv4 carried inside IPv6 included;
a host is resolved once and refused before connecting unless every address is global; the POST goes to the checked
address with the URL's host in `Host` and, over https, as the name the certificate must hold; redirects fail; the
deadline covers the whole request, a dripping receiver included; at most 1 KiB of the answer is read."""

import socket
import ssl
import time
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime
from ipaddress import ip_address

import pytest
import trustme
from standardwebhooks.webhooks import Webhook as StandardWebhook

from open_scheduler.service import delivery
from open_scheduler.service.delivery import Answer, Unreachable, check, is_global, post, retry_at, sign

from .receivers import Raw, Receiver, Reply, Resolver, read_request

SECONDS = timedelta(seconds=5)
NOW = datetime(2026, 12, 3, 9, tzinfo=UTC)


@pytest.mark.parametrize(
    ("address", "expected"),
    [
        ("8.8.8.8", True),
        ("10.0.0.1", False),
        ("127.0.0.1", False),
        ("169.254.169.254", False),  # cloud metadata
        ("100.64.0.1", False),  # shared address space (carrier-grade NAT)
        ("172.16.0.1", False),
        ("192.168.1.1", False),
        ("0.0.0.0", False),
        ("192.0.2.1", False),  # documentation
        ("198.18.0.1", False),  # benchmarking
        ("224.0.0.1", False),  # multicast, which `ipaddress` calls global
        ("255.255.255.255", False),
        ("2606:4700:4700::1111", True),
        ("::1", False),
        ("::", False),
        ("fe80::1", False),
        ("fd00::1", False),
        ("fec0::1", False),  # deprecated site-local, which `ipaddress` calls global
        ("2001:db8::1", False),  # documentation
        ("ff02::1", False),
        ("::10.0.0.1", False),  # deprecated IPv4-compatible
        ("::8.8.8.8", False),
        ("::ffff:0:10.0.0.1", False),  # IPv4-translated
        ("5f00::1", False),  # segment routing
        ("::ffff:8.8.8.8", True),  # IPv4-mapped
        ("::ffff:10.0.0.1", False),
        ("::ffff:127.0.0.1", False),
        ("::ffff:169.254.169.254", False),
        ("64:ff9b::808:808", True),  # NAT64 of 8.8.8.8
        ("64:ff9b::a00:1", False),  # NAT64 of 10.0.0.1
        ("64:ff9b::7f00:1", False),
        ("64:ff9b:1::808:808", False),  # local-use NAT64
        ("2002:808:808::1", True),  # 6to4 of 8.8.8.8
        ("2002:a00:1::1", False),  # 6to4 of 10.0.0.1
        ("2002:7f00:1::1", False),
        ("2001:0:4136:e378:8000:63bf:f7f7:f7f7", True),  # Teredo: server 65.54.227.120, client 8.8.8.8
        ("2001:0:4136:e378:8000:63bf:f5ff:fffe", False),  # Teredo: client 10.0.0.1
        ("2001:0:a00:1:8000:63bf:f7f7:f7f7", False),  # Teredo: server 10.0.0.1
    ],
)
def test_is_global(address: str, expected: bool) -> None:
    assert is_global(ip_address(address)) is expected


def test_check_returns_the_addresses_and_refuses_any_that_isnt_global(monkeypatch: pytest.MonkeyPatch) -> None:
    Resolver(
        monkeypatch,
        {
            "public.example.com": ["93.184.215.14", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"],
            "private.example.com": ["10.1.2.3"],
            "mixed.example.com": ["93.184.215.14", "10.1.2.3"],
            "nowhere.example.com": [],
        },
    )
    assert [sockaddr[0] for _, sockaddr in check("public.example.com", 443, allow_private=False)] == [
        "93.184.215.14",
        "2606:2800:21f:cb07:6820:80da:af6b:8b2c",
    ]
    for host in ("private.example.com", "mixed.example.com", "10.1.2.3", "127.0.0.1", "::1", "::ffff:127.0.0.1"):
        with pytest.raises(Unreachable) as refused:
            check(host, 443, allow_private=False)
        assert str(refused.value) == "the host has an address that isn't public"  # not which: it may be internal
    assert [sockaddr[0] for _, sockaddr in check("mixed.example.com", 443, allow_private=True)] == [
        "93.184.215.14",
        "10.1.2.3",
    ]
    with pytest.raises(Unreachable, match=r"^the host name doesn't resolve$"):
        check("nowhere.example.com", 443, allow_private=True)


def test_a_host_that_resolves_to_a_private_address_is_refused_before_connecting(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    receiver = Receiver()
    try:
        Resolver(monkeypatch, {"hooks.example.com": ["127.0.0.1"]})
        answer = post(f"http://hooks.example.com:{receiver.port}/in", b"{}", {}, timeout=SECONDS, allow_private=False)
        assert answer == Answer(None, error="the host has an address that isn't public")
        assert receiver.received == []
    finally:
        receiver.close()


def test_the_post_goes_to_the_checked_address_with_the_urls_host(monkeypatch: pytest.MonkeyPatch) -> None:
    receiver = Receiver()
    try:
        receiver.replies = [Reply(202, {"x-seen": "yes"}, b"thanks")]
        resolver = Resolver(monkeypatch, {"hooks.example.com": ["127.0.0.1"]})
        url = f"http://hooks.example.com:{receiver.port}/in/coming?token=abc#ignored"
        answer = post(url, b'{"a":1}', {"x-test": "1"}, timeout=SECONDS, allow_private=True)
        assert answer == Answer(202, response="thanks")
        assert resolver.asked == ["hooks.example.com"]  # once: the connection goes to the address it checked
        [got] = receiver.received
        assert (got.path, got.body, got.headers["x-test"]) == ("/in/coming?token=abc", b'{"a":1}', "1")
        assert got.headers["host"] == f"hooks.example.com:{receiver.port}"
        answer = post(f"http://127.0.0.1:{receiver.port}", b"{}", {}, timeout=SECONDS, allow_private=True)
        assert (answer.status, receiver.received[-1].path) == (200, "/")
    finally:
        receiver.close()


def test_a_redirect_is_a_failure_and_isnt_followed() -> None:
    receiver, elsewhere = Receiver(), Receiver()
    try:
        receiver.replies = [Reply(308, {"location": f"{elsewhere.url}/moved"}, b"")]
        answer = post(f"{receiver.url}/in", b"{}", {}, timeout=SECONDS, allow_private=True)
        assert answer == Answer(308, response="", error="redirects aren't followed")
        assert elsewhere.received == []
    finally:
        receiver.close()
        elsewhere.close()


def test_the_answer_keeps_its_status_retry_after_and_text() -> None:
    def answer(connection: socket.socket) -> None:
        read_request(connection)
        body = b"busy\x00 \xc3\xa9 \xc3"  # a NUL, an "é" and half of another character
        head = b"HTTP/1.1 503 Service Unavailable\r\nRetry-After: 120\r\nContent-Length: %d\r\n\r\n" % len(body)
        connection.sendall(head + body)

    raw = Raw(answer)
    try:
        got = post(f"http://127.0.0.1:{raw.port}/", b"{}", {}, timeout=SECONDS, allow_private=True)
        assert got == Answer(503, response="busy� é ", retry_after="120")
    finally:
        raw.close()


def test_a_dripping_receiver_is_cut_at_the_deadline() -> None:
    def drip(connection: socket.socket) -> None:
        read_request(connection)
        connection.sendall(b"HTTP/1.1 200 OK\r\nX-Slow: ")
        for _ in range(400):  # a byte every 25 ms, for 10 seconds: no single read ever waits long
            connection.sendall(b"z")
            time.sleep(0.025)

    raw = Raw(drip)
    try:
        started = time.monotonic()
        got = post(f"http://127.0.0.1:{raw.port}/", b"{}", {}, timeout=timedelta(seconds=0.5), allow_private=True)
        assert time.monotonic() - started < 3
        assert got == Answer(None, error="no answer within 0.5 seconds")
    finally:
        raw.close()


def test_only_the_first_kib_of_the_answer_is_read() -> None:
    size = 64 << 20

    def flood(connection: socket.socket) -> None:
        read_request(connection)
        connection.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n" % size)
        chunk = b"a" * 65536
        for _ in range(size // len(chunk)):
            connection.sendall(chunk)

    raw = Raw(flood)
    try:
        got = post(f"http://127.0.0.1:{raw.port}/", b"{}", {}, timeout=SECONDS, allow_private=True)
        assert got == Answer(200, response="a" * 1024)
    finally:
        raw.close()
    assert len(raw.failed) == 1  # the receiver couldn't send it all: the connection closed after the first KiB


def test_no_answer_is_a_failure() -> None:
    with socket.create_server(("127.0.0.1", 0)) as listener:
        free = listener.getsockname()[1]
    refused = post(f"http://127.0.0.1:{free}/", b"{}", {}, timeout=SECONDS, allow_private=True)
    assert refused == Answer(None, error="the connection was refused")

    def hang_up(connection: socket.socket) -> None:
        read_request(connection)

    def garbage(connection: socket.socket) -> None:
        read_request(connection)
        connection.sendall(b"Hello there\r\n\r\n")

    for serve, error in ((hang_up, "the receiver closed the connection without answering"),
                         (garbage, "the answer isn't HTTP")):  # fmt: skip
        raw = Raw(serve)
        try:
            assert post(f"http://127.0.0.1:{raw.port}/", b"{}", {}, timeout=SECONDS, allow_private=True) == Answer(
                None, error=error
            )
        finally:
            raw.close()


def test_https_expects_a_certificate_for_the_urls_host(monkeypatch: pytest.MonkeyPatch) -> None:
    ca = trustme.CA()
    served = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    ca.issue_cert("hooks.example.com").configure_cert(served)
    trusted = ssl.create_default_context()
    ca.configure_trust(trusted)

    def answer(connection: socket.socket) -> None:
        with served.wrap_socket(connection, server_side=True) as tls:
            read_request(tls)
            tls.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")

    raw = Raw(answer)
    try:
        Resolver(monkeypatch, {"hooks.example.com": ["127.0.0.1"], "other.example.com": ["127.0.0.1"]})
        ok = post(f"https://hooks.example.com:{raw.port}/", b"{}", {}, timeout=SECONDS, allow_private=True, tls=trusted)
        assert ok == Answer(200, response="ok")
        wrong = post(
            f"https://other.example.com:{raw.port}/", b"{}", {}, timeout=SECONDS, allow_private=True, tls=trusted
        )
        assert wrong.status is None
        assert wrong.error is not None and wrong.error.startswith("the certificate was refused: ")
        assert "other.example.com" in wrong.error
        untrusted = post(f"https://hooks.example.com:{raw.port}/", b"{}", {}, timeout=SECONDS, allow_private=True)
        assert untrusted.error is not None and untrusted.error.startswith("the certificate was refused: ")
    finally:
        raw.close()


def test_sign_matches_the_standard_webhooks_reference() -> None:
    secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"
    body = '{"type":"booking.created","data":{"name":"Zoë"}}'.encode()
    at = datetime(2026, 12, 3, 9, 30, 15, tzinfo=UTC)
    expected = StandardWebhook(secret).sign("msg_2KWPBgLlAfxdpx2AI54pPJ85f4W", at, body)
    assert sign(secret, "msg_2KWPBgLlAfxdpx2AI54pPJ85f4W", int(at.timestamp()), body) == expected


def test_retry_after_is_seconds_or_a_date_at_most_a_day_ahead() -> None:
    assert retry_at(None, NOW) is None
    assert retry_at("120", NOW) == NOW + timedelta(seconds=120)
    assert retry_at(" 7 ", NOW) == NOW + timedelta(seconds=7)
    assert retry_at("0", NOW) is None
    assert retry_at("99999999999", NOW) == NOW + timedelta(hours=24)
    assert retry_at(format_datetime(NOW + timedelta(hours=1), usegmt=True), NOW) == NOW + timedelta(hours=1)
    assert retry_at(format_datetime(NOW + timedelta(days=9), usegmt=True), NOW) == NOW + timedelta(hours=24)
    assert retry_at(format_datetime(NOW - timedelta(hours=1), usegmt=True), NOW) is None
    for nonsense in ("-5", "1.5", "soon", "", "²", "Mon, 99 Foo 2026 25:61:61 GMT"):
        assert retry_at(nonsense, NOW) is None


def test_the_limits() -> None:
    limits = (delivery.MAX_ANSWER, delivery.MAX_RETRY_AFTER, delivery.KEEP_ATTEMPTS)
    assert limits == (1024, timedelta(hours=24), timedelta(days=30))
