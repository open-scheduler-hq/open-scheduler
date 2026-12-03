"""Webhooks (M3 spec §7.3–§7.5): where the tenant's events go. Every route needs `tenant.admin`."""

import uuid

from fastapi import Response

from ...schemas import Page, WebhookAttemptOut, WebhookIn, WebhookOut, WebhookPatch, WebhookPingOut, WebhookSecretOut
from ..routing import Cursor, ExternalIdFilter, Limit, Session, make_router, no_content, problems

__all__ = ["webhooks"]

webhooks = make_router("webhooks")


@webhooks.get("/webhooks", responses=problems())
def list_webhooks(
    s: Session, limit: Limit = 100, cursor: Cursor = None, external_id: ExternalIdFilter = None
) -> Page[WebhookOut]:
    """The tenant's webhooks, without their secrets."""
    return s.webhooks.list(limit=limit, cursor=cursor, external_id=external_id)


@webhooks.post("/webhooks", status_code=201, responses=problems(409, 415))
def create_webhook(s: Session, body: WebhookIn) -> WebhookSecretOut:
    """The answer holds the webhook's secret, which no later answer shows: keep it to check the signatures (Standard
    Webhooks). With `include_private`, needs `workspace.view_private` in every workspace the webhook reaches."""
    return s.webhooks.create(body)


@webhooks.get("/webhooks/{webhook_id}", responses=problems())
def get_webhook(s: Session, webhook_id: uuid.UUID) -> WebhookOut:
    return s.webhooks.get(webhook_id)


@webhooks.patch("/webhooks/{webhook_id}", responses=problems(409, 415))
def update_webhook(s: Session, webhook_id: uuid.UUID, body: WebhookPatch) -> WebhookOut:
    """With `include_private` on, pointing the webhook somewhere new (its url, events or workspaces, or turning it or
    `include_private` on) needs `workspace.view_private` in every workspace it then reaches."""
    return s.webhooks.update(webhook_id, body)


@webhooks.delete("/webhooks/{webhook_id}", status_code=204, response_class=Response, responses=problems())
def delete_webhook(s: Session, webhook_id: uuid.UUID) -> Response:
    """Its attempts go with it."""
    s.webhooks.delete(webhook_id)
    return no_content()


@webhooks.post("/webhooks/{webhook_id}/rotate-secret", responses=problems())
def rotate_webhook_secret(s: Session, webhook_id: uuid.UUID) -> WebhookSecretOut:
    """A new secret, which signs every attempt from now on; the answer holds it, and no later answer will."""
    return s.webhooks.rotate_secret(webhook_id)


@webhooks.post("/webhooks/{webhook_id}/ping", status_code=202, responses=problems())
def ping_webhook(s: Session, webhook_id: uuid.UUID) -> WebhookPingOut:
    """Sends a `webhook.ping` message to this webhook alone, once, also while it's off. Its attempt shows in the
    webhook's attempts, with the answer's `message_id`."""
    return s.webhooks.ping(webhook_id)


@webhooks.get("/webhooks/{webhook_id}/attempts", responses=problems())
def list_webhook_attempts(
    s: Session, webhook_id: uuid.UUID, limit: Limit = 100, cursor: Cursor = None
) -> Page[WebhookAttemptOut]:
    """The webhook's attempts of the last 30 days, newest first."""
    return s.webhooks.attempts(webhook_id, limit=limit, cursor=cursor)
