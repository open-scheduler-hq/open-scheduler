"""Finding and naming users and groups for `principals` fields (M8 spec §2.1): one route with two modes, a search by
`query` and names by `principal`, both for admins and both through the host's optional `PrincipalSearch`."""

from typing import Annotated, Literal

from fastapi import Query

from ...engine.fields import Issue
from ...errors import ValidationFailed
from ...schemas import NamedPrincipalOut
from ...service.principals import MAX_FOUND, MAX_NAMED
from ..routing import Session, make_router, problems

__all__ = ["principals"]

principals = make_router("principals")


@principals.get("/principals", responses=problems(501))
def find_principals(
    s: Session,
    query: Annotated[
        str | None, Query(min_length=2, max_length=100, description="Find users and groups whose name has this text.")
    ] = None,
    kind: Annotated[
        list[Literal["user", "group"]] | None, Query(description="What to find; both by default. Repeatable.")
    ] = None,
    limit: Annotated[int, Query(ge=1, le=MAX_FOUND)] = MAX_FOUND,
    principal: Annotated[
        list[str] | None,
        Query(max_length=MAX_NAMED, description="Name these instead, as `user:<id>` or `group:<id>`. Repeatable."),
    ] = None,
) -> list[NamedPrincipalOut]:
    """Users and groups for a `principals` field (M8 spec §2.1), as the host's `search_principals` finds them by
    `query`, or names them by `principal` (exactly one of the two). Only names go out, never emails. One the host
    can't name comes back with its id as name and `known: false`. `tenant.admin`, or `workspace.admin` in some
    workspace; 501 `principals.unsupported` when the host's hooks can't find users and groups."""
    if (query is None) == (principal is None):
        raise ValidationFailed([Issue("value.invalid", ("query",), {"reason": "query_or_principal"})])
    if principal is not None:
        return s.principal_directory.name(principal)
    assert query is not None
    return s.principal_directory.search(query, kinds=kind or ("user", "group"), limit=limit)
