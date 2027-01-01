"""Webhooks (M3 spec §7.3–§7.5): where the tenant's events go. Tenant admins manage them, at most 20 a tenant: each is a
lane of deliveries the worker runs (§7.2). The secret is returned on create and on rotate only; no read and no event
holds it. It is kept sealed with the host's key (M9 spec §2.5), bound to its row; without a key it is kept as it was
shown, and a process with the key seals those it finds (`seal_kept_secrets`) and rotates them with the rest
(`SecretRotator`). A webhook that delivers private data may be pointed somewhere only by those who may see that data:
`workspace.view_private` in every workspace it reaches, and tenant-wide when it reaches all of them, since workspaces
made later join it."""

import base64
import secrets
import uuid
from collections.abc import Sequence
from typing import Final

from sqlalchemy import Connection, delete, func, select, update

from ..engine.fields import Issue
from ..errors import NotFound, ValidationFailed
from ..ids import uuid7
from ..plugins.declarations import EncryptedColumn
from ..schemas import (
    Page,
    WebhookAttemptOut,
    WebhookIn,
    WebhookOut,
    WebhookPatch,
    WebhookPingOut,
    WebhookSecretOut,
)
from ..secrets import SecretError, SecretStore
from ..storage import Database
from ..storage.base import utcnow
from ..storage.models import Webhook, WebhookAttempt, Workspace
from ..storage.tenant import OSSession
from . import events, jobs
from .context import Context, check_filters, ensure_external_id_free, get_or_404, paginate, raise_issues
from .convert import webhook_attempt_out, webhook_out, workspace_out
from .webhook_rules import PING, pattern_issues, url_issues

__all__ = [
    "MAX_WEBHOOKS",
    "PLAIN_PREFIX",
    "SECRET_COLUMN",
    "SecretRotator",
    "Webhooks",
    "new_secret",
    "open_secret",
    "seal_kept_secrets",
]

_ROUTING = frozenset({"url", "events", "workspace_ids"})  # where private data goes, and which
SECRET_COLUMN: Final = EncryptedColumn("os_webhook", "secret")
MAX_WEBHOOKS: Final = 20  # a tenant's
PLAIN_PREFIX: Final = "whsec_"  # how a secret kept as it was shown starts; a sealed one never does


def new_secret() -> str:
    """`whsec_` and the base64 of 32 random bytes, the HMAC key (Standard Webhooks)."""
    return "whsec_" + base64.b64encode(secrets.token_bytes(32)).decode("ascii")


class Webhooks:
    """`secrets`: the host's store, which seals the secrets (None: kept as shown)."""

    def __init__(self, ctx: Context, secrets: SecretStore | None = None) -> None:
        self._ctx = ctx
        self._secrets = secrets

    def get(self, id: uuid.UUID) -> WebhookOut:
        with self._ctx.read() as s:
            self._ctx.authorize("tenant.admin", None)
            return webhook_out(get_or_404(s, Webhook, id))

    def create(self, data: WebhookIn) -> WebhookSecretOut:
        """The answer holds the secret; nothing else ever will. 422 `webhook.too_many` past the tenant's 20."""
        with self._ctx.write() as s:
            self._ctx.authorize("tenant.admin", None)
            if (s.scalar(select(func.count()).select_from(Webhook)) or 0) >= MAX_WEBHOOKS:
                raise ValidationFailed(
                    [Issue("webhook.too_many", (), {"max": MAX_WEBHOOKS})], f"a tenant has at most {MAX_WEBHOOKS}"
                )
            raise_issues(
                [
                    *url_issues(data.url),
                    *pattern_issues(data.events, self._ctx.plugins.event_actions),
                    *_workspace_issues(s, data.workspace_ids, ()),
                ]
            )
            if data.include_private:
                self._authorize_private(s, data.workspace_ids)
            ensure_external_id_free(s, Webhook, data.external_id)
            now = utcnow()
            secret = new_secret()
            webhook = Webhook(
                id=uuid7(),
                url=data.url,
                events=list(data.events),
                workspace_ids=[str(id) for id in data.workspace_ids],
                include_private=data.include_private,
                active=data.active,
                secret="",
                secret_rotated_at=None,
                description=data.description,
                meta=data.metadata,
                external_id=data.external_id,
                created_at=now,
                updated_at=now,
            )
            webhook.secret = _sealed(self._secrets, secret, webhook.id)
            s.add(webhook)
            s.flush()
            out = webhook_out(webhook)
            events.created(s, "webhook", out, workspace_id=None)
            return WebhookSecretOut(**out.model_dump(), secret=secret)

    def update(self, id: uuid.UUID, patch: WebhookPatch) -> WebhookOut:
        """With `include_private` on after the update, an active webhook whose url, events or workspaces change, or
        that starts delivering private data (turned on, or `include_private` turned on), asks what creating it asks.
        `workspace_ids` may keep ids of workspaces deleted since (§7.3: they're ignored), and `events` patterns of a
        plugin that is gone."""
        with self._ctx.write() as s:
            self._ctx.authorize("tenant.admin", None)
            webhook = get_or_404(s, Webhook, id)
            changes = patch.changes()
            issues: list[Issue] = []
            if "url" in changes:
                issues += url_issues(changes["url"])
            if "events" in changes:
                issues += pattern_issues(changes["events"], self._ctx.plugins.event_actions, webhook.events)
            if "workspace_ids" in changes:
                issues += _workspace_issues(s, changes["workspace_ids"], webhook.workspace_ids)
            raise_issues(issues)
            before = webhook_out(webhook)
            changed = {name: value for name, value in changes.items() if getattr(before, name) != value}
            after = before.model_copy(update=changed)
            if _sends_private(after) and (not _sends_private(before) or changed.keys() & _ROUTING):
                self._authorize_private(s, after.workspace_ids)
            if "external_id" in changed:
                ensure_external_id_free(s, Webhook, changed["external_id"], webhook.id)
            for name, value in changed.items():
                if name == "workspace_ids":
                    webhook.workspace_ids = [str(id) for id in value]
                elif name == "metadata":
                    webhook.meta = value
                else:
                    setattr(webhook, name, value)
            if changed:
                webhook.updated_at = utcnow()
            s.flush()
            out = webhook_out(webhook)
            events.updated(s, "webhook", before, out, workspace_id=None)
            return out

    def delete(self, id: uuid.UUID) -> None:
        """Its attempts go with it. Deliveries queued for it end without an attempt."""
        with self._ctx.write() as s:
            self._ctx.authorize("tenant.admin", None)
            # Locked first, so an attempt being logged (`delivery.lock_webhook`) is written before its attempts go.
            webhook = s.scalars(select(Webhook).where(Webhook.id == id).with_for_update()).first()
            if webhook is None:
                raise NotFound(f"Webhook {id} not found")
            events.deleted(s, "webhook", webhook_out(webhook), workspace_id=None)
            s.execute(delete(WebhookAttempt).where(WebhookAttempt.webhook_id == webhook.id))
            s.delete(webhook)

    def rotate_secret(self, id: uuid.UUID) -> WebhookSecretOut:
        """A new secret, which signs every attempt from now on (retries of earlier messages too). The answer holds it;
        the event (`webhook.updated`) holds only the time."""
        with self._ctx.write() as s:
            self._ctx.authorize("tenant.admin", None)
            webhook = get_or_404(s, Webhook, id)
            before = webhook_out(webhook)
            now = utcnow()
            secret = new_secret()
            webhook.secret = _sealed(self._secrets, secret, webhook.id)
            webhook.secret_rotated_at = now
            webhook.updated_at = now
            s.flush()
            out = webhook_out(webhook)
            events.updated(s, "webhook", before, out, workspace_id=None)
            return WebhookSecretOut(**out.model_dump(), secret=secret)

    def ping(self, id: uuid.UUID) -> WebhookPingOut:
        """Queue a `webhook.ping` message to this webhook alone, also while it's off, so a receiver can be tested before
        it's switched on (M3 spec §7.5). It's tried once and isn't an event."""
        with self._ctx.write() as s:
            self._ctx.authorize("tenant.admin", None)
            webhook = get_or_404(s, Webhook, id)
            message_id = uuid7()
            payload = {"webhook_id": str(webhook.id), "message_id": str(message_id)}
            jobs.queue(s, PING, payload, now=self._ctx.now())
            return WebhookPingOut(message_id=message_id)

    def attempts(self, id: uuid.UUID, *, limit: int = 100, cursor: str | None = None) -> Page[WebhookAttemptOut]:
        """The webhook's attempts, newest first. The answer to a message that held private data shows only to readers
        who may see private data tenant-wide (`workspace.view_private` without a workspace): a receiver may echo what
        it got."""
        with self._ctx.read() as s:
            self._ctx.authorize("tenant.admin", None)
            get_or_404(s, Webhook, id)
            shown: list[bool] = []  # asked once, at the first private attempt

            def convert(attempt: WebhookAttempt) -> WebhookAttemptOut:
                if attempt.private and not shown:
                    shown.append(self._ctx.allowed("workspace.view_private", None))
                return webhook_attempt_out(attempt, response=not attempt.private or shown[0])

            base = select(WebhookAttempt).where(WebhookAttempt.webhook_id == id)
            return paginate(s, base, WebhookAttempt, limit=limit, cursor=cursor, convert=convert, descending=True)

    def _authorize_private(self, s: OSSession, workspace_ids: Sequence[uuid.UUID]) -> None:
        """`workspace.view_private` in every workspace the webhook reaches (ids of deleted ones are ignored), and
        without a workspace when it reaches all of them."""
        reached = select(Workspace).order_by(Workspace.id)
        if workspace_ids:
            reached = reached.where(Workspace.id.in_(set(workspace_ids)))
        else:
            self._ctx.authorize("workspace.view_private", None)
        for workspace in s.scalars(reached):
            self._ctx.authorize("workspace.view_private", workspace_out(workspace))

    # `list` comes last: as a class attribute it would shadow the builtin in the signatures above.
    def list(self, *, limit: int = 100, cursor: str | None = None, external_id: str | None = None) -> Page[WebhookOut]:
        check_filters(external_id=external_id)
        with self._ctx.read() as s:
            self._ctx.authorize("tenant.admin", None)
            base = select(Webhook)
            if external_id is not None:
                base = base.where(Webhook.external_id == external_id)
            return paginate(s, base, Webhook, limit=limit, cursor=cursor, convert=webhook_out)


def _sends_private(webhook: WebhookOut) -> bool:
    return webhook.active and webhook.include_private


def _workspace_issues(s: OSSession, ids: Sequence[uuid.UUID], kept: Sequence[str]) -> list[Issue]:
    """Each id names a workspace of the tenant, once. An id the webhook already lists may name one deleted since."""
    found = set(s.scalars(select(Workspace.id).where(Workspace.id.in_(set(ids))))) if ids else set[uuid.UUID]()
    known = found | {uuid.UUID(id) for id in kept}
    issues: list[Issue] = []
    seen: set[uuid.UUID] = set()
    for position, id in enumerate(ids):
        if id in seen:
            issues.append(Issue("value.invalid", ("workspace_ids", position), {"reason": "duplicate"}))
        elif id not in known:
            issues.append(Issue("reference.not_found", ("workspace_ids", position), {"id": str(id)}))
        seen.add(id)
    return issues


# --- the secret at rest (M9 spec §2.5) --------------------------------------------------------------------------------


def _sealed(store: SecretStore | None, secret: str, row_id: uuid.UUID) -> str:
    """What `os_webhook.secret` keeps: the secret sealed with the host's key, bound to its row; without a key, the
    secret as it was shown."""
    return secret if store is None else store.seal(secret.encode(), where=SECRET_COLUMN, row_id=row_id)


def open_secret(store: SecretStore | None, kept: str, row_id: uuid.UUID) -> str:
    """The secret `os_webhook.secret` keeps for the row: one kept as shown, or one the store opens. `SecretError` for a
    sealed one without a store, or one the store can't open (another key, another row)."""
    if kept.startswith(PLAIN_PREFIX):
        return kept
    if store is None:
        raise SecretError(
            "the webhook's secret is sealed with the host's key, and this process has none: give it as "
            "OPEN_SCHEDULER_SECRET_KEY (create_app(secret_key=…))"
        )
    return store.open(kept, where=SECRET_COLUMN, row_id=row_id).decode()


def _reseal(connection: Connection, store: SecretStore, *, rotate: bool) -> int:
    """Seal the secrets kept as shown, and with `rotate` re-seal those not under the store's current key, across
    tenants (a system query); how many changed."""
    found = 0
    for row_id, kept in connection.execute(select(Webhook.id, Webhook.secret)).all():
        if kept.startswith(PLAIN_PREFIX):
            plain = kept
        elif rotate and store.needs_rotation(kept):
            plain = store.open(kept, where=SECRET_COLUMN, row_id=row_id).decode()
        else:
            continue
        sealed = _sealed(store, plain, row_id)
        connection.execute(update(Webhook).where(Webhook.id == row_id, Webhook.secret == kept).values(secret=sealed))
        found += 1
    return found


def seal_kept_secrets(db: Database, store: SecretStore) -> int:
    """Seal the secrets of every tenant that are kept as they were shown (before this version, or while the host had no
    key); how many. The worker runs it at its start and daily, when its scheduler has the key."""
    with db.system_write() as connection:
        return _reseal(connection, store, rotate=False)


class SecretRotator:
    """`rotate-secrets` for webhook secrets (M9 spec §2.5): seals those kept as shown, and re-seals those not under the
    current key, in the rotation's transaction."""

    def rotate(self, connection: Connection, box: SecretStore) -> int:
        return _reseal(connection, box, rotate=True)
