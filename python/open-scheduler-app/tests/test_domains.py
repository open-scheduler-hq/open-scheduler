"""Domain names under IDNA 2008 (auto-join, a provider's email domains, an email's envelope): `ß` and `ς` are letters
of their own, so `straße.de` is never `strasse.de`, another domain."""

import pytest

from open_scheduler_app.domains import ascii_domain, email_domain, envelope_domain, same_domain
from open_scheduler_app.errors import AppError
from open_scheduler_app.organizations import check_domains
from open_scheduler_app.organizations import email_domain as organizations_email_domain


def test_sharp_s_and_final_sigma_stay_letters_of_their_own() -> None:
    assert ascii_domain("straße.de") == "xn--strae-oqa.de"
    assert ascii_domain("strasse.de") == "strasse.de"
    assert ascii_domain("ςa.gr") == "xn--a-xmb.gr"
    assert email_domain("a@Straße.DE") == organizations_email_domain("a@straße.de") == "xn--strae-oqa.de"
    assert email_domain("a@münchen.de") == "xn--mnchen-3ya.de"
    assert not same_domain("pat@straße.example", "pat@strasse.example")
    assert same_domain("pat@STRAßE.example", "Pat@xn--strae-oqa.example")
    assert same_domain("admin@LOCALHOST", "admin@localhost") and not same_domain("a@localhost", "a@local")


@pytest.mark.parametrize(
    "value", ["", " x.example", "x", "*.x.example", "https://x.example", "a@x.example", "a_b.example", "a-.example"]
)
def test_what_isnt_a_domain_name(value: str) -> None:
    assert ascii_domain(value) is None


def test_auto_join_domains_are_stored_under_idna_2008() -> None:
    assert check_domains(["Straße.de", "xn--strae-oqa.de", "strasse.de"]) == ["xn--strae-oqa.de", "strasse.de"]
    with pytest.raises(AppError) as refused:
        check_domains(["x.example", "*.example"])
    assert refused.value.code == "domain.invalid"


def test_an_envelope_keeps_ascii_domains_as_they_are() -> None:
    assert envelope_domain("localhost") == "localhost"
    assert envelope_domain("[192.0.2.1]") == "[192.0.2.1]"
    assert envelope_domain("fußball.de") == "xn--fuball-cta.de"
    assert envelope_domain("a​b.de") is None  # a zero-width space: not a letter IDNA 2008 allows
