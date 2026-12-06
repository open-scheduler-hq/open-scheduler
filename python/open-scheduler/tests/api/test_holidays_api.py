"""Holiday regions for a calendar screen (M7 spec §3.5): `GET /v1/holidays/countries` lists the countries the
holiday library knows, by ISO code (UIs name them with `Intl.DisplayNames`); `GET /v1/holidays/countries/{code}`
gives a country's categories, languages (BCP 47) and regions, each named by the library's own name for it. No tenant
data: every tenant gets the same answer."""

import re

from fastapi.testclient import TestClient

from .build import problem

BCP_47 = re.compile(r"^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2}|-\d{3})?$")


def test_the_countries_are_listed_by_code(client: TestClient) -> None:
    response = client.get("/v1/holidays/countries")
    assert response.status_code == 200, response.text
    countries = response.json()
    assert {"code": "DE"} in countries and {"code": "US"} in countries
    codes = [c["code"] for c in countries]
    assert codes == sorted(codes) and len(codes) == len(set(codes)) > 100
    assert all(set(c) == {"code"} for c in countries)


def test_a_country_has_its_categories_languages_and_named_regions(client: TestClient) -> None:
    germany = client.get("/v1/holidays/countries/DE").json()
    assert germany["code"] == "DE"
    assert "public" in germany["categories"]
    assert "de" in germany["languages"] and "en-US" in germany["languages"]
    assert all(BCP_47.match(tag) for tag in germany["languages"]), germany["languages"]
    regions = {r["code"]: r["name"] for r in germany["regions"]}
    assert regions["BY"] == "Bayern" and regions["BW"] == "Baden-Württemberg" and regions["BE"] == "Berlin"


def test_regions_without_a_name_are_named_by_their_codes(client: TestClient) -> None:
    belgium = client.get("/v1/holidays/countries/BE").json()
    assert belgium["regions"] and all(r["name"] == r["code"] for r in belgium["regions"])


def test_an_unknown_country_is_a_404(client: TestClient) -> None:
    for code in ("XX", "de", "DEU"):
        body = problem(client.get(f"/v1/holidays/countries/{code}"), 404, "holidays.unknown_country")
        assert body["params"] == {"country": code}


def test_every_tenant_gets_the_same_answer(client: TestClient) -> None:
    for path in ("/v1/holidays/countries", "/v1/holidays/countries/DE"):
        acme = client.get(path).json()
        assert client.get(path, headers={"X-Tenant": "globex", "X-User": "zed"}).json() == acme


def test_signing_in_is_needed(client: TestClient) -> None:
    problem(client.get("/v1/holidays/countries", headers={"X-User": ""}), 401, "unauthenticated")
