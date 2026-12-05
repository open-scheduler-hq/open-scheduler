"""Users the host remembers (M6 spec §2.5): a tenant admin makes it forget one, e.g. when they leave."""

from typing import Annotated

from fastapi import Query, Response

from ..routing import Session, make_router, no_content, problems

__all__ = ["users"]

users = make_router("users")

UserId = Annotated[str, Query(min_length=1, max_length=255, description="The user's id, as the host gives it.")]


@users.delete("/users", status_code=204, responses=problems())
def forget_user(s: Session, id: UserId) -> Response:
    """Forget what the host remembers of the user `id`, such as the users an engine has seen in tokens (M6 spec §2.5),
    through its `forget_user`: their calendar feeds stop at once, until they're seen again. 404 `user.not_found` when
    the host doesn't know them, or keeps no users. `tenant.admin`."""
    s.forget_user(id)
    return no_content()
