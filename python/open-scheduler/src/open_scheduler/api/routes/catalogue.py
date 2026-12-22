"""Workspaces, resource types and resources: the same five endpoints each (spec §5.2)."""

import uuid
from typing import Annotated

from fastapi import Query, Response

from ...schemas import (
    Page,
    ResourceIn,
    ResourceOut,
    ResourcePage,
    ResourcePatch,
    ResourceTypeIn,
    ResourceTypeOut,
    ResourceTypePatch,
    WorkspaceIn,
    WorkspaceOut,
    WorkspacePage,
    WorkspacePatch,
)
from ...service.resources import MAX_LISTED_IDS
from ..routing import (
    Cursor,
    ExternalIdFilter,
    Include,
    Limit,
    ResourceIdFilter,
    Session,
    UserIdFilter,
    included,
    make_router,
    no_content,
    problems,
)

__all__ = ["resource_types", "resources", "workspaces"]

workspaces = make_router("workspaces")
resource_types = make_router("resource types")
resources = make_router("resources")


# --- workspaces -------------------------------------------------------------------------------------------------------


@workspaces.get("/workspaces", responses=problems())
def list_workspaces(
    s: Session,
    limit: Limit = 100,
    cursor: Cursor = None,
    external_id: ExternalIdFilter = None,
    resource_id: ResourceIdFilter = None,
    include: Include = None,
) -> WorkspacePage:
    """The workspaces the user may view; with `resource_id`, those whose tree has the resource (a resource's page,
    M8 spec §10). `include=actions` adds `actions`: for each workspace of the page, what the host's hook allows the
    user there (`book`, `book_others`, `approve`, `override`, `admin`), as hints for a UI; each write is still
    checked."""
    asked = included(include, ("actions",))
    return s.workspaces.list(
        limit=limit,
        cursor=cursor,
        external_id=external_id,
        resource_id=resource_id,
        include_actions="actions" in asked,
    )


@workspaces.post("/workspaces", status_code=201, responses=problems(409, 415))
def create_workspace(s: Session, body: WorkspaceIn) -> WorkspaceOut:
    return s.workspaces.create(body)


@workspaces.get("/workspaces/{workspace_id}", responses=problems())
def get_workspace(s: Session, workspace_id: uuid.UUID) -> WorkspaceOut:
    return s.workspaces.get(workspace_id)


@workspaces.patch("/workspaces/{workspace_id}", responses=problems(409, 415))
def update_workspace(s: Session, workspace_id: uuid.UUID, body: WorkspacePatch) -> WorkspaceOut:
    return s.workspaces.update(workspace_id, body)


@workspaces.delete("/workspaces/{workspace_id}", status_code=204, response_class=Response, responses=problems())
def delete_workspace(s: Session, workspace_id: uuid.UUID) -> Response:
    """Deletes the workspace with its tree, booking types and bookings. Resources stay."""
    s.workspaces.delete(workspace_id)
    return no_content()


# --- resource types ---------------------------------------------------------------------------------------------------


@resource_types.get("/resource-types", responses=problems())
def list_resource_types(
    s: Session, limit: Limit = 100, cursor: Cursor = None, external_id: ExternalIdFilter = None
) -> Page[ResourceTypeOut]:
    return s.resource_types.list(limit=limit, cursor=cursor, external_id=external_id)


@resource_types.post("/resource-types", status_code=201, responses=problems(409, 415))
def create_resource_type(s: Session, body: ResourceTypeIn) -> ResourceTypeOut:
    return s.resource_types.create(body)


@resource_types.get("/resource-types/{resource_type_id}", responses=problems())
def get_resource_type(s: Session, resource_type_id: uuid.UUID) -> ResourceTypeOut:
    return s.resource_types.get(resource_type_id)


@resource_types.patch("/resource-types/{resource_type_id}", responses=problems(409, 415))
def update_resource_type(s: Session, resource_type_id: uuid.UUID, body: ResourceTypePatch) -> ResourceTypeOut:
    return s.resource_types.update(resource_type_id, body)


@resource_types.delete(
    "/resource-types/{resource_type_id}", status_code=204, response_class=Response, responses=problems(409)
)
def delete_resource_type(s: Session, resource_type_id: uuid.UUID) -> Response:
    """409 `resource_type.in_use` while resources use the type."""
    s.resource_types.delete(resource_type_id)
    return no_content()


# --- resources --------------------------------------------------------------------------------------------------------


@resources.get("/resources", responses=problems())
def list_resources(
    s: Session,
    limit: Limit = 100,
    cursor: Cursor = None,
    resource_type_id: uuid.UUID | None = None,
    external_id: ExternalIdFilter = None,
    q: str | None = None,
    user_id: UserIdFilter = None,
    id: Annotated[
        list[uuid.UUID] | None,
        Query(max_length=MAX_LISTED_IDS, description="Only these resources, 1–100. Repeatable."),
    ] = None,
    include: Include = None,
) -> ResourcePage:
    """`q` finds resources whose name contains the text, ignoring case; `user_id`, the resource that is this user;
    `id`, those of these that exist, in the list's order (unknown ones are left out). `include=users` adds `users` and
    `groups`: the names of those the page's `principals` fields name, as far as the caller sees those fields (M8 spec
    §2.1)."""
    return s.resources.list(
        limit=limit,
        cursor=cursor,
        resource_type_id=resource_type_id,
        external_id=external_id,
        q=q,
        user_id=user_id,
        ids=id,
        include=included(include, ("users",)),
    )


@resources.post("/resources", status_code=201, responses=problems(409, 415))
def create_resource(s: Session, body: ResourceIn) -> ResourceOut:
    return s.resources.create(body)


@resources.get("/resources/{resource_id}", responses=problems())
def get_resource(s: Session, resource_id: uuid.UUID) -> ResourceOut:
    return s.resources.get(resource_id)


@resources.patch("/resources/{resource_id}", responses=problems(409, 415))
def update_resource(s: Session, resource_id: uuid.UUID, body: ResourcePatch) -> ResourceOut:
    return s.resources.update(resource_id, body)


@resources.delete("/resources/{resource_id}", status_code=204, response_class=Response, responses=problems(409))
def delete_resource(s: Session, resource_id: uuid.UUID) -> Response:
    """Removes the resource from every workspace tree. 409 `resource.in_use` while bookings use it."""
    s.resources.delete(resource_id)
    return no_content()


@resources.post("/resources/{resource_id}/anonymize", responses=problems())
def anonymize_resource(s: Session, resource_id: uuid.UUID) -> ResourceOut:
    """Keep the resource and its bookings, and clear what identifies it (M10 spec §3.11): the name becomes "Former
    member" and a six-digit number; its fields, user, description, metadata and external id are cleared; its calendar
    is unset, and deleted when nothing else uses it. Other balances and reports don't change, and the event log keeps
    what earlier events recorded. For a resource that bookings use, which can't be deleted (`resource.in_use`)."""
    return s.resources.anonymize(resource_id)
