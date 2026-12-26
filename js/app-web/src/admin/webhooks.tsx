/**
 * The webhooks in the admin area (`/o/<id>/admin/webhooks`): the list with a summary of each (its events, workspaces,
 * private details, how its last delivery went or that it's off) and Delete; a new one, whose signing secret shows once
 * and is held only by the page; a webhook's page that sends only what changed (never a secret), sends a ping and says
 * how it went, rotates the secret once asked, and lists the recent attempts.
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiProblem, problemOf, unwrap } from '../api/problems';
import type { EventTypeOut, WebhookAttemptOut, WebhookOut } from '../api/types';
import { useApi } from '../api/use-api';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { AddButton, useHolds } from '../ui/add-button';
import { BackLink } from '../ui/back-link';
import { ConfirmButton } from '../ui/confirm-button';
import { Empty } from '../ui/empty';
import { CheckboxField, Field, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded, ShowMore } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { ListCell, ListRow, ListTable } from '../ui/table';
import { Tag } from '../ui/tag';
import { timeAgo } from '../ui/when';
import { readCatalog } from './catalog';
import { EventPicker, patternsOf, useEventNames } from './event-picker';
import { AdminList, focusAfterRow, Lead, RowRefusal, rowIn, useFocusLater } from './list';
import { NewSecret } from './new-secret';
import { Part } from './part';
import { formProblem, useRereadOnForbidden } from './refusal';
import { StatusLine } from './status-line';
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

/** What a delivery came to: the answer's status, or why there was none. */
const resultOf = (row: WebhookAttemptOut) => String(row.status_code ?? row.error ?? '');

/** An address is one long word: without a width of its own its column would be a few letters wide. */
const Address = styled(Link)({ display: 'inline-block', minWidth: '9rem' });

/** How a webhook's last delivery went; nothing while it is read, or when it can't be: its page says more. */
function LastAttempt(props: { webhookId: string }) {
  const { t, tag, zone } = useI18n();
  const { library } = useClients();
  const read = useApi(
    (signal) =>
      unwrap(
        library.GET('/v1/webhooks/{webhook_id}/attempts', {
          params: { path: { webhook_id: props.webhookId }, query: { limit: 1 } },
          signal,
        }),
      ),
    [library, props.webhookId],
  );
  if (!read.data) return null;
  const [last] = read.data.items;
  if (!last) return t('app.webhooks.noAttempts');
  const ago = timeAgo(last.attempted_at, tag, zone);
  if (last.succeeded)
    return (
      <Tag wrap tone="success">
        {t('app.webhooks.lastDelivered', { ago })}
      </Tag>
    );
  return (
    <>
      <Tag wrap tone="error">
        {t('app.webhooks.lastFailed', { ago })}
      </Tag>
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.25, overflowWrap: 'anywhere' }}>
        {resultOf(last)}
      </Typography>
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

  const holds = useHolds(paged.items);
  const start = <AddButton to={`/o/${org}/admin/webhooks/new`}>{t('app.webhooks.new')}</AddButton>;
  return (
    <Page title={t('app.admin.webhooks')} actions={holds && start}>
      <p>{t('app.webhooks.intro')}</p>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        <div ref={listArea}>
          <AdminList<WebhookOut>
            caption={t('app.admin.webhooks')}
            empty={t('app.webhooks.none')}
            start={start}
            rows={paged.items ?? []}
            rowKey={(webhook) => webhook.id}
            columns={[
              {
                key: 'url',
                label: t('app.webhooks.url'),
                cell: (webhook) => <Address to={`/o/${org}/admin/webhooks/${webhook.id}`}>{webhook.url}</Address>,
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
                key: 'last',
                label: t('app.webhooks.last'),
                cell: (webhook) =>
                  webhook.active ? <LastAttempt webhookId={webhook.id} /> : <Tag wrap>{t('app.webhooks.off')}</Tag>,
              },
            ]}
            actions={(webhook) => (
              <>
                <ConfirmButton
                  label={t('app.delete')}
                  confirm={t('app.webhooks.deleteConfirm')}
                  onConfirm={() => void remove(webhook)}
                />
                {refusal?.id === webhook.id && <RowRefusal>{translator.formatProblem(refusal.problem)}</RowRefusal>}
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
      <BackLink to={`/o/${org}/admin/webhooks`}>{t('app.webhooks.all')}</BackLink>
      {made ? (
        <>
          <Lead>
            <Notice kind="success">{t('app.webhooks.created')}</Notice>
          </Lead>
          <NewSecret label={t('app.webhooks.secret')} value={made.secret} note={t('app.webhooks.shownOnce')} />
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

/** How often, and how many times, the page looks for the ping it sent: its delivery is a job, done in a moment. */
const PING_POLL = 1000;
const PING_TRIES = 15;

/** `awaited`: the message of a ping just sent; it is looked for until it is among the attempts, which then show it. */
function Attempts(props: { webhookId: string; awaited: string | null }) {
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
    [library, props.webhookId],
    (row) => row.id,
  );
  const when = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'medium', timeZone: zone });
  const { awaited, webhookId } = props;
  // A new function each time it is rendered: the search for the ping is not to start again for that.
  const reload = useRef(paged.reload);
  reload.current = paged.reload;
  const ping = awaited === null ? undefined : paged.items?.find((row) => row.message_id === awaited);
  const arrived = useRef<HTMLTableRowElement>(null);

  // Looked for aside, so that the table isn't emptied each time: it is read again once the ping is there.
  useEffect(() => {
    if (awaited === null) return;
    const gone = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async (left: number) => {
      const params = { path: { webhook_id: webhookId }, query: { limit: ATTEMPTS_PAGE } };
      const there = await unwrap(
        library.GET('/v1/webhooks/{webhook_id}/attempts', { params, signal: gone.signal }),
      ).then(
        (page) => page.items.some((row) => row.message_id === awaited),
        () => true, // the table's own read says why it can't be read
      );
      if (gone.signal.aborted) return;
      if (there) reload.current();
      else if (left > 1) timer = setTimeout(() => void look(left - 1), PING_POLL);
    };
    void look(PING_TRIES);
    return () => {
      gone.abort();
      clearTimeout(timer);
    };
  }, [awaited, webhookId, library]);

  const shown = ping !== undefined;
  useEffect(() => {
    if (shown) arrived.current?.scrollIntoView({ block: 'nearest' });
  }, [shown]);

  const said = () => {
    if (awaited === null) return null;
    if (!ping) return t('app.webhooks.pinged');
    return ping.succeeded ? t('app.webhooks.pingDelivered') : t('app.webhooks.pingFailed', { result: resultOf(ping) });
  };

  return (
    <Part title={t('app.webhooks.attempts')}>
      <StatusLine>{said()}</StatusLine>
      <Lead>
        <Button onClick={paged.reload} disabled={paged.loading}>
          {t('app.webhooks.reload')}
        </Button>
      </Lead>
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        {paged.items?.length === 0 ? (
          <Empty title={t('app.webhooks.noAttempts')} />
        ) : (
          <AttemptTable
            label={t('app.webhooks.attempts')}
            columns={ATTEMPT_COLUMNS.map((key) => ({
              label: t(`app.webhooks.column.${key}`),
              number: NUMBERS.has(key),
            }))}
          >
            {(paged.items ?? []).map((row) => (
              <ListRow key={row.id} ref={row.message_id === awaited ? arrived : undefined}>
                <ListCell label={t('app.webhooks.column.when')}>{when.format(new Date(row.attempted_at))}</ListCell>
                <ListCell label={t('app.webhooks.column.event')}>{row.type}</ListCell>
                <ListCell label={t('app.webhooks.column.attempt')} number>
                  {row.attempt}
                </ListCell>
                <ListCell label={t('app.webhooks.column.result')}>{resultOf(row)}</ListCell>
                <ListCell label={t('app.webhooks.column.duration')} number>
                  {t('app.webhooks.duration', { ms: row.duration_ms })}
                </ListCell>
                <ListCell label={t('app.webhooks.column.outcome')}>
                  <Tag tone={row.succeeded ? 'success' : 'error'}>
                    {t(row.succeeded ? 'app.webhooks.succeeded' : 'app.webhooks.failed')}
                  </Tag>
                </ListCell>
                <ListCell label={t('app.webhooks.column.response')}>
                  {row.response
                    ? (row.response.split('\n')[0] ?? '')
                    : row.private
                      ? t('app.webhooks.hiddenPrivate')
                      : ''}
                </ListCell>
              </ListRow>
            ))}
          </AttemptTable>
        )}
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
    </Part>
  );
}

const ATTEMPT_COLUMNS = ['when', 'event', 'attempt', 'result', 'duration', 'outcome', 'response'] as const;
const NUMBERS: ReadonlySet<string> = new Set(['attempt', 'duration']);

/** What a receiver answered may be one long word. */
const AttemptTable = styled(ListTable)({ '& td': { overflowWrap: 'anywhere' }, '& th': { hyphens: 'auto' } });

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
  const [awaited, setAwaited] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const rotating = useRef(false);
  const later = useFocusLater();
  const webhook = saved?.id === id ? saved : read.data;
  const all = <BackLink to={`/o/${org}/admin/webhooks`}>{t('app.webhooks.all')}</BackLink>;

  if (gone || read.problem?.status === 404) {
    return (
      <Page title={t('app.admin.webhooks')}>
        {all}
        <Lead>
          <Notice kind="info">{t('app.webhooks.gone')}</Notice>
        </Lead>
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
    setAwaited(null);
    try {
      const sent = await unwrap(
        library.POST('/v1/webhooks/{webhook_id}/ping', { params: { path: { webhook_id: webhook.id } } }),
      );
      setProblem(null);
      setNote(null);
      setAwaited(sent.message_id);
    } catch (error) {
      refuse(error);
    }
  };

  const rotate = async () => {
    // One at a time: of two answers, the one that comes last needn't hold the secret that counts.
    if (!webhook || rotating.current) return;
    rotating.current = true;
    try {
      const { secret: fresh, ...rest } = await unwrap(
        library.POST('/v1/webhooks/{webhook_id}/rotate-secret', { params: { path: { webhook_id: webhook.id } } }),
      );
      setSaved(rest);
      setNote(null);
      setSecret(fresh);
    } catch (error) {
      refuse(error);
    } finally {
      rotating.current = false;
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
      <StatusLine ref={statusLine}>{note}</StatusLine>
      {problem && (
        <Lead>
          <Notice kind="error">{translator.formatProblem(problem)}</Notice>
        </Lead>
      )}
      {secret && <NewSecret label={t('app.webhooks.secret')} value={secret} note={t('app.webhooks.shownOnce')} />}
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
            <Part title={t('app.webhooks.testAndSecret')}>
              <Actions>
                <Button onClick={() => void ping()}>{t('app.webhooks.ping')}</Button>
                {/* Asks first: the old secret stops working at once. */}
                <ConfirmButton
                  label={t('app.webhooks.rotate')}
                  question={t('app.webhooks.rotateWarning')}
                  confirm={t('app.webhooks.rotateConfirm')}
                  onConfirm={() => void rotate()}
                />
              </Actions>
            </Part>
            <Attempts webhookId={webhook.id} awaited={awaited} />
          </>
        )}
      </Loaded>
    </Page>
  );
}
