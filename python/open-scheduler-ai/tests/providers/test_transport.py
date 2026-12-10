"""The one transport every provider request goes through (M9 spec §2.3)."""

from collections.abc import Iterator
from typing import Any

import httpcore2
import httpx2
import pytest

from open_scheduler.service.delivery import Address, Unreachable
from open_scheduler_ai.providers.transport import (
    Network,
    PinnedBackend,
    PinnedTransport,
    Refused,
    host_resolver,
    pinned_client,
    proxy_for,
)

TABLE = {
    "api.example": ["93.184.215.14"],
    "loopback.example": ["127.0.0.1"],
    "private.example": ["10.1.2.3"],
    "link-local.example": ["169.254.169.254"],
    "v6-loopback.example": ["::1"],
    "mapped.example": ["::ffff:10.0.0.1"],
    "mixed.example": ["93.184.215.14", "192.168.1.5"],
}


def ok(request: httpx2.Request) -> httpx2.Response:
    return httpx2.Response(200, json={"ok": True, "headers": dict(request.headers)})


def client(*, allow_private: bool = False, send: Any = None, **kwargs: Any) -> httpx2.Client:
    network = Network(resolve=host_resolver(TABLE), send=httpx2.MockTransport(send or ok))
    return pinned_client(allow_private=allow_private, environ={}, timeout=5, network=network, **kwargs)


def code_of(call: Any) -> str:
    with pytest.raises(Refused) as raised:
        call()
    return raised.value.code


@pytest.mark.parametrize(
    "host", ["loopback.example", "private.example", "link-local.example", "v6-loopback.example", "mapped.example"]
)
def test_private_addresses_are_refused_unless_allowed(host: str) -> None:
    assert code_of(lambda: client().get(f"https://{host}/v1/models")) == "ai.address_refused"
    assert client(allow_private=True).get(f"https://{host}/v1/models").status_code == 200


def test_a_name_with_one_private_address_among_public_ones_is_refused() -> None:
    assert code_of(lambda: client().get("https://mixed.example/")) == "ai.address_refused"


def test_a_name_that_doesnt_resolve_is_unreachable() -> None:
    assert code_of(lambda: client().get("https://nowhere.example/")) == "ai.unreachable"


def test_a_redirect_is_refused() -> None:
    def moved(request: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(302, headers={"location": "http://10.0.0.1/"})

    assert code_of(lambda: client(send=moved).get("https://api.example/")) == "ai.provider_error"


def test_http_reaches_private_addresses_only() -> None:
    assert code_of(lambda: client(allow_private=True).get("http://api.example/v1")) == "ai.address_refused"
    assert client(allow_private=True).get("http://private.example:11434/v1").status_code == 200
    assert code_of(lambda: client().get("http://private.example:11434/v1")) == "ai.address_refused"


def test_an_answer_over_4_mib_is_refused() -> None:
    class Endless(httpx2.SyncByteStream):
        def __iter__(self) -> Iterator[bytes]:
            for _ in range(5):
                yield b"x" * (1024 * 1024)

    def huge(request: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(200, stream=Endless())

    assert code_of(lambda: client(send=huge).get("https://api.example/")) == "ai.provider_error"


def test_headers_we_didnt_set_are_dropped() -> None:
    keep = {"x-api-key", "content-type", "host", "accept", "user-agent", "content-length", "accept-encoding"}

    def kept(name: str) -> bool:
        return name.lower() in keep

    answer = client(keep_header=kept).get(
        "https://api.example/", headers={"x-api-key": "k", "openai-organization": "org-x", "traceparent": "00-1"}
    )
    sent = answer.json()["headers"]
    assert sent["x-api-key"] == "k" and "openai-organization" not in sent and "traceparent" not in sent


def test_the_proxy_is_https_proxy_unless_no_proxy_exempts_the_host() -> None:
    environ = {"HTTPS_PROXY": "http://proxy.example:3128", "NO_PROXY": "internal.example,.corp.example"}
    assert proxy_for("api.anthropic.com", environ) == "http://proxy.example:3128"
    assert proxy_for("internal.example", environ) is None
    assert proxy_for("llm.corp.example", environ) is None
    assert proxy_for("api.anthropic.com", {}) is None
    transport = PinnedTransport(allow_private=False, environ=environ, network=Network(resolve=host_resolver(TABLE)))
    direct = transport.transport_for(httpx2.URL("https://internal.example/"))
    proxied = transport.transport_for(httpx2.URL("https://api.example/"))
    assert proxied is not direct
    assert isinstance(proxied._pool, httpcore2.HTTPProxy)  # pyright: ignore[reportAttributeAccessIssue, reportUnknownMemberType]
    transport.close()


class Dials(httpcore2.NetworkBackend):
    def __init__(self) -> None:
        self.dialled: list[str] = []

    def connect_tcp(self, host: str, port: int, *args: Any, **kwargs: Any) -> httpcore2.NetworkStream:
        self.dialled.append(host)
        raise httpcore2.ConnectError("not in a test")


def test_the_backend_dials_only_the_address_it_checked() -> None:
    """A name that answers public, then private (DNS rebinding), never reaches the private address: the dial checks
    the addresses it dials, and dials the address, not the name."""
    answers: list[list[str]] = [["93.184.215.14"], ["10.0.0.9"]]

    def rebinding(host: str, port: int, allow_private: bool) -> list[Address]:
        return host_resolver({host: answers.pop(0)})(host, port, allow_private)

    dials = Dials()
    backend = PinnedBackend(rebinding, False, dials)
    with pytest.raises(httpcore2.ConnectError):
        backend.connect_tcp("rebind.example", 443)
    assert dials.dialled == ["93.184.215.14"]
    with pytest.raises(httpcore2.ConnectError, match="refused"):
        backend.connect_tcp("rebind.example", 443)
    assert dials.dialled == ["93.184.215.14"]


def test_the_check_uses_the_webhooks_rules() -> None:
    with pytest.raises(Unreachable):
        host_resolver(TABLE)("private.example", 443, False)


def test_answers_are_asked_for_uncompressed_and_a_compressed_one_is_refused() -> None:
    """The cap counts what is read; a compressed answer would grow past it once decoded (the review, finding 8)."""
    import gzip

    bomb = gzip.compress(b"\0" * (8 * 1024 * 1024))

    def compressed(request: httpx2.Request) -> httpx2.Response:
        assert request.headers["accept-encoding"] == "identity"
        return httpx2.Response(200, content=bomb, headers={"content-encoding": "gzip"})

    assert code_of(lambda: client(send=compressed).get("https://api.example/")) == "ai.provider_error"
    assert client().get("https://api.example/").json()["headers"]["accept-encoding"] == "identity"


def test_a_private_host_never_goes_through_the_proxy() -> None:
    """`HTTPS_PROXY` is for public hosts (docs/ai.md): a proxy resolves the name again, so the checked address
    wouldn't be the one dialled (the review, finding 9)."""
    environ = {"HTTPS_PROXY": "http://proxy.example:3128"}
    transport = PinnedTransport(allow_private=True, environ=environ, network=Network(resolve=host_resolver(TABLE)))
    chosen: list[bool] = []
    real = transport.transport_for

    def spy(url: httpx2.URL, *, public: bool = True) -> httpx2.BaseTransport:
        chosen.append(public)
        return httpx2.MockTransport(ok)

    transport.transport_for = spy  # type: ignore[method-assign]
    transport.handle_request(httpx2.Request("GET", "https://private.example/v1"))
    transport.handle_request(httpx2.Request("GET", "https://api.example/v1"))
    assert chosen == [False, True]
    direct = real(httpx2.URL("https://private.example/v1"), public=False)
    assert not isinstance(direct._pool, httpcore2.HTTPProxy)  # pyright: ignore[reportAttributeAccessIssue, reportUnknownMemberType]
    transport.close()
