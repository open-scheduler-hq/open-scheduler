/**
 * The webhooks in the admin area (`/o/<id>/admin/webhooks`): the list with a summary
 * of each (its events, workspaces, private details, whether it's on) and Delete; a new one, whose signing secret shows
 * once and is held only by the page; a webhook's page that sends only what changed (never a secret), sends a ping,
 * rotates the secret once asked, and lists the recent attempts.
 */
import type { Problem } from '@open-scheduler/core';
import { type FormEvent, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiProblem, problemOf, unwrap } from '../api/problems';
import type { EventTypeOut, WebhookOut } from '../api/types';
import { useApi } from '../api/use-api';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { CheckboxField, Field, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded, ShowMore } from '../ui/loaded';
import { Page } from '../ui/page';
import { ShownOnce } from '../ui/shown-once';
import { readCatalog } from './catalog';
import { EventPicker, patternsOf, useEventNames } from './event-picker';
import { AdminList, focusAfterRow, rowIn, useFocusLater } from './list';
import { formProblem, useRereadOnForbidden } from './refusal';
import { WorkspacePicker, workspaceIdsOf } from './workspace-picker';

const WEBHOOKS_PAGE = 50;
const ATTEMPTS_PAGE = 20;

interface WebhookValues {
  url: string;
  events: string[];
  workspace_ids: string[];
  include_private: boolean;
  active: boolean;
  description: string | null;
}

/** The form's webhook; both pickers' refusals at once. */
function valuesOf(data: FormData): WebhookValues {
  const refused: { path: string[]; code: string }[] = [];
  const read = <T,>(get: () => T, fallback: T): T => {
    try {
      return get();
    } catch (error) {
      if (!(error instanceof ApiProblem)) throw error;
      for (const item of error.problem.errors ?? []) refused.push({ path: item.path.map(String), code: item.code });
      return fallback;
    }
  };
  const events = read(() => patternsOf(data), []);
  const workspaceIds = read(() => workspaceIdsOf(data, 'workspace_ids'), []);
  if (refused.length > 0) throw formProblem(refused);
  const text = (name: string) => String(data.get(name) ?? '').trim();
  return {
    url: text('url'),
    events,
    workspace_ids: workspaceIds,
    include_private: data.get('include_private') === 'on',
    active: data.get('active') === 'on',
    description: text('description') || null,
  };
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
}

/** What `values` changes in `stored`. */
function webhookChanges(stored: WebhookOut, values: WebhookValues): Partial<WebhookValues> {
  const changes: Partial<WebhookValues> = {};
  if (values.url !== stored.url) changes.url = values.url;
  if (!sameSet(values.events, stored.events)) changes.events = values.events;
  if (!sameSet(values.workspace_ids, stored.workspace_ids)) changes.workspace_ids = values.workspace_ids;
  if (values.include_private !== stored.include_private) changes.include_private = values.include_private;
  if (values.active !== stored.active) changes.active = values.active;
  if (values.description !== stored.description) changes.description = values.description;
  return changes;
}

/** The webhook form's fields, once the event types and the admin's workspaces are read. */
function useWebhookFormData() {
  const { library } = useClients();
  const types = useApi((signal) => unwrap(library.GET('/v1/event-types', { signal })), [library]);
  const catalog = useApi((signal) => readCatalog(library, signal, { workspaces: true }), [library]);
  useRereadOnForbidden(catalog.problem);
  return {
    types: types.data,
    workspaces: catalog.data?.workspaces,
    loading: (types.loading && !types.data) || (catalog.loading && !catalog.data),
    problem: types.problem ?? catalog.problem,
    reload() {
      types.reload();
      catalog.reload();
    },
  };
}

function WebhookFields(props: {
  webhook?: WebhookOut;
  types: readonly EventTypeOut[];
  workspaces: readonly { id: string; name: string }[];
}) {
  const { t } = useI18n();
  const { webhook } = props;
  return (
    <>
      <Field
        name="url"
        label={t('app.webhooks.url')}
        type="url"
        required
        autoComplete="off"
        spellCheck={false}
        defaultValue={webhook?.url ?? ''}
      />
      <EventPicker types={props.types} defaultValue={webhook?.events ?? []} />
      <WorkspacePicker name="workspace_ids" workspaces={props.workspaces} defaultValue={webhook?.workspace_ids ?? []} />
      <CheckboxField
        name="include_private"
        label={t('app.webhooks.includePrivate')}
        hint={t('app.webhooks.includePrivateHint')}
        defaultChecked={webhook?.include_private ?? false}
      />
      <CheckboxField name="active" label={t('app.webhooks.active')} defaultChecked={webhook?.active ?? true} />
      <TextAreaField
        name="description"
        label={t('app.webhooks.description')}
        rows={2}
        defaultValue={webhook?.description ?? ''}
      />
    </>
  );
}

export function WebhooksPage() {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const { org = '' } = useParams();
  const names = useEventNames();
  const paged = usePaged<WebhookOut>(
    (cursor, signal) =>
      unwrap(
        library.GET('/v1/webhooks', {
          params: { query: { limit: WEBHOOKS_PAGE, ...(cursor ? { cursor } : {}) } },
          signal,
        }),
      ),
    [library],
    (webhook) => webhook.id,
  );
  useRereadOnForbidden(paged.problem);
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const listArea = useRef<HTMLDivElement>(null);
  const later = useFocusLater();

  const remove = async (webhook: WebhookOut) => {
    setRefusal(null);
    setNote(null);
    const moveOn = focusAfterRow(rowIn(listArea.current, webhook.id), statusLine.current);
    try {
      await unwrap(library.DELETE('/v1/webhooks/{webhook_id}', { params: { path: { webhook_id: webhook.id } } }));
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (found.problem.status !== 404) {
        setRefusal({ id: webhook.id, problem: found.problem });
        return;
      }
    }
    paged.remove(webhook.id);
    setNote(t('app.webhooks.deleted'));
    later(moveOn);
  };

  const events = (webhook: WebhookOut) =>
    webhook.events.includes('*')
      ? t('app.webhooks.everyEvent')
      : [...new Set(webhook.events.map((pattern) => pattern.split('.')[0] ?? pattern))].map(names.kind).join(', ');

  return (
    <Page title={t('app.admin.webhooks')}>
      <p>{t('app.webhooks.intro')}</p>
      <p className="list-note" role="status" tabIndex={-1} ref={statusLine}>
        {note}
      </p>
      <div className="admin-toolbar">
        <Link className="button primary" to={`/o/${org}/admin/webhooks/new`}>
          {t('app.webhooks.new')}
        </Link>
      </div>
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        <div ref={listArea}>
          <AdminList<WebhookOut>
            caption={t('app.admin.webhooks')}
            empty={t('app.webhooks.none')}
            rows={paged.items ?? []}
            rowKey={(webhook) => webhook.id}
            columns={[
              {
                key: 'url',
                label: t('app.webhooks.url'),
                cell: (webhook) => <Link to={`/o/${org}/admin/webhooks/${webhook.id}`}>{webhook.url}</Link>,
              },
              { key: 'events', label: t('app.webhooks.events'), cell: events },
              {
                key: 'workspaces',
                label: t('app.webhooks.workspaces'),
                cell: (webhook) =>
                  webhook.workspace_ids.length === 0
                    ? t('app.webhooks.workspaceMode.all')
                    : t('app.webhooks.workspaceCount', { count: webhook.workspace_ids.length }),
              },
              {
                key: 'private',
                label: t('app.webhooks.privateColumn'),
                cell: (webhook) => t(webhook.include_private ? 'app.yes' : 'app.no'),
              },
              {
                key: 'active',
                label: t('app.webhooks.active'),
                cell: (webhook) => t(webhook.active ? 'app.yes' : 'app.no'),
              },
            ]}
            actions={(webhook) => (
              <>
                <ConfirmButton
                  label={t('app.delete')}
                  confirm={t('app.webhooks.deleteConfirm')}
                  onConfirm={() => void remove(webhook)}
                />
                {refusal?.id === webhook.id && (
                  <p className="field-error" role="alert">
                    {translator.formatProblem(refusal.problem)}
                  </p>
                )}
              </>
            )}
          />
        </div>
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
    </Page>
  );
}

export function NewWebhookPage() {
  const { t } = useI18n();
  const { library } = useClients();
  const { org = '' } = useParams();
  const form = useWebhookFormData();
  // The secret lives here only: never in storage, the address or the router's state (decision 10).
  const [made, setMade] = useState<{ id: string; secret: string } | null>(null);

  const create = async (data: FormData) => {
    const answer = await unwrap(library.POST('/v1/webhooks', { body: valuesOf(data) }));
    setMade({ id: answer.id, secret: answer.secret });
  };

  return (
    <Page title={t('app.webhooks.new')}>
      <p>
        <Link to={`/o/${org}/admin/webhooks`}>{t('app.webhooks.all')}</Link>
      </p>
      {made ? (
        <>
          <p className="notice">{t('app.webhooks.created')}</p>
          <ShownOnce label={t('app.webhooks.secret')} value={made.secret} note={t('app.webhooks.shownOnce')} />
          <p>
            <Link to={`/o/${org}/admin/webhooks/${made.id}`}>{t('app.webhooks.open')}</Link>
          </p>
        </>
      ) : (
        <Loaded loading={form.loading} problem={form.problem} reload={form.reload}>
          {form.types && form.workspaces && (
            <Form
              onSubmit={create}
              submit={t('app.webhooks.create')}
              notes={{ forbidden: t('app.webhooks.privateForbidden') }}
            >
              <WebhookFields types={form.types} workspaces={form.workspaces} />
            </Form>
          )}
        </Loaded>
      )}
    </Page>
  );
}

function Attempts(props: { webhookId: string; revision: number }) {
  const { t, tag, zone } = useI18n();
  const { library } = useClients();
  const paged = usePaged(
    (cursor, signal) =>
      unwrap(
        library.GET('/v1/webhooks/{webhook_id}/attempts', {
          params: {
            path: { webhook_id: props.webhookId },
            query: { limit: ATTEMPTS_PAGE, ...(cursor ? { cursor } : {}) },
          },
          signal,
        }),
      ),
    [library, props.webhookId, props.revision],
    (row) => row.id,
  );
  const when = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'medium', timeZone: zone });

  return (
    <section className="admin-section" aria-labelledby="webhook-attempts-heading">
      <h2 id="webhook-attempts-heading">{t('app.webhooks.attempts')}</h2>
      <div className="admin-toolbar">
        <button type="button" className="button" onClick={paged.reload} disabled={paged.loading}>
          {t('app.webhooks.reload')}
        </button>
      </div>
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        {paged.items?.length === 0 ? (
          <p>{t('app.webhooks.noAttempts')}</p>
        ) : (
          <div className="admin-list">
            <table>
              <caption className="visually-hidden">{t('app.webhooks.attempts')}</caption>
              <thead>
                <tr>
                  {(['when', 'event', 'attempt', 'result', 'duration', 'outcome', 'response'] as const).map((key) => (
                    <th key={key} scope="col">
                      {t(`app.webhooks.column.${key}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(paged.items ?? []).map((row) => (
                  <tr key={row.id}>
                    <td data-label={t('app.webhooks.column.when')}>{when.format(new Date(row.attempted_at))}</td>
                    <td data-label={t('app.webhooks.column.event')}>{row.type}</td>
                    <td data-label={t('app.webhooks.column.attempt')}>{row.attempt}</td>
                    <td data-label={t('app.webhooks.column.result')}>{row.status_code ?? row.error ?? ''}</td>
                    <td data-label={t('app.webhooks.column.duration')}>
                      {t('app.webhooks.duration', { ms: row.duration_ms })}
                    </td>
                    <td data-label={t('app.webhooks.column.outcome')}>
                      <span className={row.succeeded ? 'tag' : 'tag problem'}>
                        {t(row.succeeded ? 'app.webhooks.succeeded' : 'app.webhooks.failed')}
                      </span>
                    </td>
                    <td data-label={t('app.webhooks.column.response')}>
                      {row.response
                        ? (row.response.split('\n')[0] ?? '')
                        : row.private
                          ? t('app.webhooks.hiddenPrivate')
                          : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
    </section>
  );
}

/** "Rotate the secret": asks first, as the old secret stops working at once. */
function RotateSecret(props: { onRotate(): Promise<void> }) {
  const { t } = useI18n();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!asking) {
    return (
      <button type="button" className="button" onClick={() => setAsking(true)}>
        {t('app.webhooks.rotate')}
      </button>
    );
  }
  const rotate = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await props.onRotate();
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };
  return (
    <div className="confirm-inline">
      <p>{t('app.webhooks.rotateWarning')}</p>
      <button
        type="button"
        className="button danger"
        disabled={busy}
        // biome-ignore lint/a11y/noAutofocus: the question replaces the button that had the focus.
        autoFocus
        onClick={(event) => void rotate(event)}
      >
        {t('app.webhooks.rotateConfirm')}
      </button>{' '}
      <button type="button" className="button" onClick={() => setAsking(false)}>
        {t('app.keep')}
      </button>
    </div>
  );
}

export function WebhookPage() {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const { org = '', webhook: id = '' } = useParams();
  const read = useApi(
    (signal) => unwrap(library.GET('/v1/webhooks/{webhook_id}', { params: { path: { webhook_id: id } }, signal })),
    [library, id],
  );
  const form = useWebhookFormData();
  const [saved, setSaved] = useState<WebhookOut | null>(null);
  const [gone, setGone] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const webhook = saved?.id === id ? saved : read.data;
  const all = (
    <p>
      <Link to={`/o/${org}/admin/webhooks`}>{t('app.webhooks.all')}</Link>
    </p>
  );

  if (gone || read.problem?.status === 404) {
    return (
      <Page title={t('app.admin.webhooks')}>
        <p>{t('app.webhooks.gone')}</p>
        {all}
      </Page>
    );
  }

  const announce = (text: string) => {
    setProblem(null);
    setNote(text);
    later(() => statusLine.current?.focus());
  };

  /** A refusal of a ping or a rotation; a 404 means the webhook is gone. */
  const refuse = (error: unknown) => {
    const found = problemOf(error);
    if (found.handled) return;
    if (found.problem.status === 404) setGone(true);
    else setProblem(found.problem);
  };

  const save = async (data: FormData) => {
    if (!webhook) return;
    setNote(null);
    setProblem(null);
    const changes = webhookChanges(webhook, valuesOf(data));
    if (Object.keys(changes).length === 0) {
      announce(t('app.admin.unchanged'));
      return;
    }
    try {
      setSaved(
        await unwrap(
          library.PATCH('/v1/webhooks/{webhook_id}', { params: { path: { webhook_id: webhook.id } }, body: changes }),
        ),
      );
    } catch (error) {
      if (problemOf(error).problem.status === 404) {
        setGone(true);
        return;
      }
      throw error;
    }
    announce(t('app.admin.saved'));
  };

  const ping = async () => {
    if (!webhook) return;
    try {
      await unwrap(library.POST('/v1/webhooks/{webhook_id}/ping', { params: { path: { webhook_id: webhook.id } } }));
      announce(t('app.webhooks.pinged'));
      setRevision((value) => value + 1);
    } catch (error) {
      refuse(error);
    }
  };

  const rotate = async () => {
    if (!webhook) return;
    try {
      const { secret: fresh, ...rest } = await unwrap(
        library.POST('/v1/webhooks/{webhook_id}/rotate-secret', { params: { path: { webhook_id: webhook.id } } }),
      );
      setSaved(rest);
      setNote(null);
      setSecret(fresh);
    } catch (error) {
      refuse(error);
    }
  };

  const editable = webhook && [
    webhook.url,
    webhook.events,
    webhook.workspace_ids,
    webhook.include_private,
    webhook.active,
    webhook.description,
  ];

  return (
    <Page title={webhook?.url ?? t('app.admin.webhooks')}>
      {all}
      <p className="list-note" role="status" tabIndex={-1} ref={statusLine}>
        {note}
      </p>
      {problem && (
        <p className="notice problem" role="alert">
          {translator.formatProblem(problem)}
        </p>
      )}
      {secret && <ShownOnce label={t('app.webhooks.secret')} value={secret} note={t('app.webhooks.shownOnce')} />}
      <Loaded
        loading={(read.loading && !webhook) || form.loading}
        problem={read.problem ?? form.problem}
        reload={() => {
          read.reload();
          form.reload();
        }}
      >
        {webhook && form.types && form.workspaces && (
          <>
            <Form
              key={JSON.stringify(editable)}
              onSubmit={save}
              submit={t('app.save')}
              notes={{ forbidden: t('app.webhooks.privateForbidden') }}
            >
              <WebhookFields webhook={webhook} types={form.types} workspaces={form.workspaces} />
            </Form>
            <section className="admin-section" aria-labelledby="webhook-test-heading">
              <h2 id="webhook-test-heading">{t('app.webhooks.testAndSecret')}</h2>
              <div className="admin-toolbar">
                <button type="button" className="button" onClick={() => void ping()}>
                  {t('app.webhooks.ping')}
                </button>
                <RotateSecret onRotate={rotate} />
              </div>
            </section>
            <Attempts webhookId={webhook.id} revision={revision} />
          </>
        )}
      </Loaded>
    </Page>
  );
}
