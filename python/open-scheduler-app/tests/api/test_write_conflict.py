"""A request whose write PostgreSQL ended because of another one (a deadlock) hears 503 `database.conflict`, from the
app's own routes as from the library's. The error here is made up, so both databases run this."""

import pytest
from sqlalchemy.exc import OperationalError

from open_scheduler_app.api import routes_session

from .conftest import World, problem


class Ended(Exception):
    sqlstate = "40P01"


def test_an_app_route_says_so_and_runs_once(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    ada = world.user("ada@x.example", "Ada")
    session = world.sign_in(ada, world.organization("Acme", ada))
    asked: list[str] = []

    def ended(name: str) -> str:
        asked.append(name)
        raise OperationalError("UPDATE osa_user", {}, Ended())

    with monkeypatch.context() as patch:
        patch.setattr(routes_session, "check_name", ended)
        answer = world.call("PATCH", "/api/app/v1/me", {"display_name": "Ada L."}, session=session)
    problem(answer, 503, "database.conflict")
    assert answer.headers["Retry-After"] == "1"
    assert asked == ["Ada L."]
    assert world.call("GET", "/api/app/v1/me", session=session).json()["display_name"] == "Ada"
