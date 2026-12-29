/**
 * The webhooks in the admin area (`/o/<id>/admin/webhooks`): the list with a summary of each (its events, workspaces,
 * private details, how its last delivery went, that it's off) and Delete; a new one in a dialog over it (`…/new`), whose
 * signing secret shows once and is held only by the page; a webhook's page that says what it sends, which "Edit" changes
 * in a dialog, sends a ping and says how it went, rotates the secret once asked, and lists the recent attempts.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Problem, Translator } from '@open-scheduler/core';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { WebhookAttemptOut, WebhookOut } from '../api/types';
import { useApi } from '../api/use-api';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { Facts } from '../reads/describe';
import { useRouteDialog } from '../routing/dialog-address';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { AddButton, useHolds } from '../ui/add-button';
import { BackLink } from '../ui/back-link';
import { Breakable } from '../ui/breakable';
import { ConfirmButton } from '../ui/confirm-button';
import { Empty } from '../ui/empty';
import { useFocusRow } from '../ui/focus-row';
import { Loaded, ShowMore } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { ListCell, ListRow, ListTable } from '../ui/table';
import { Tag } from '../ui/tag';
import { timeAgo } from '../ui/when';
import { useEventNames } from './event-picker';
import { AdminList, focusAfterRow, Lead, RowRefusal, rowIn, useFocusLater } from './list';
import { NewSecret, SECRET } from './new-secret';
import { Part } from './part';
import { useRereadOnForbidden } from './refusal';
import { StatusLine } from './status-line';
import { useWebhookChoices, WebhookDialog, type WebhookValues, webhookChanges } from './webhook-form';

const WEBHOOKS_PAGE = 50;
const ATTEMPTS_PAGE = 20;

/** What a delivery came to: the answer's status, or why there was none (the server's English for one without a code). */
const resultOf = (row: WebhookAttemptOut, t: Translator['t']) =>
  String(row.status_code ?? (row.error_code ? t(row.error_code, row.error_params) : (row.error ?? '')));

/** An address breaks after a slash, or else anywhere, without a hyphen, and has a width of its own for that. */
const Address = styled(Link)({
  display: 'inline-block',
  minWidth: '11rem',
  overflowWrap: 'anywhere',
  hyphens: 'manual',
});

/** The library keeps the attempts for 30 days (`KEEP_ATTEMPTS`): only a newer webhook is known to have sent nothing. */
const KEPT_MS = 30 * 86_400_000;
const nothingSent = (webhook: WebhookOut) =>
  Date.now() - Date.parse(webhook.created_at) < KEPT_MS ? 'app.webhooks.noAttempts' : 'app.webhooks.noneLately';

/**
 * How a webhook's last delivery went, also of one that is off: the server switches one off itself that has failed for a
 * day. Nothing while it is read, or when it can't be: the webhook's page says more.
 */
function LastDelivery(props: { webhook: WebhookOut }) {
  const { t, tag, zone } = useI18n();
  const { library } = useClients();
  const { webhook } = props;
  const read = useApi(
    (signal) =>
      unwrap(
        library.GET('/v1/webhooks/{webhook_id}/attempts', {
          params: { path: { webhook_id: webhook.id }, query: { limit: 1 } },
          signal,
        }),
      ),
    [library, webhook.id],
  );
  const last = read.data?.items[0];
  const ago = last && timeAgo(last.attempted_at, tag, zone);
  return (
    <Box sx={{ display: 'grid', justifyItems: 'start', gap: 0.5 }}>
      {!webhook.active && <Tag wrap>{t('app.webhooks.off')}</Tag>}
      {read.data && !last && webhook.active && <span>{t(nothingSent(webhook))}</span>}
      {last && (
        <Tag wrap tone={last.succeeded ? 'success' : 'error'}>
          {t(last.succeeded ? 'app.webhooks.lastDelivered' : 'app.webhooks.lastFailed', { ago: ago ?? '' })}
        </Tag>
      )}
      {last && !last.succeeded && (
        <Typography variant="body2" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>
          {resultOf(last, t)}
        </Typography>
      )}
    </Box>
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
  const dialog = useRouteDialog('webhook');
  const focusRow = useFocusRow(paged.items, statusLine);
  // What was said before the dialog is over: the same said again after it is news.
  useEffect(() => {
    if (dialog.value) setNote(null);
  }, [dialog.value]);
  // The secret lives here only: never in storage, the address or the router's state (decision 10). The page holds it,
  // not the dialog, which closes over it.
  const [secret, setSecret] = useState<string | null>(null);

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
  const start = <AddButton {...dialog.link('new')}>{t('app.webhooks.new')}</AddButton>;
  return (
    <Page title={t('app.admin.webhooks')} actions={holds && start}>
      <p>{t('app.webhooks.intro')}</p>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      {secret && <NewSecret label={t('app.webhooks.secret')} value={secret} note={t('app.webhooks.shownOnce')} />}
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
                cell: (webhook) => (
                  <Address to={`/o/${org}/admin/webhooks/${webhook.id}`}>
                    <Breakable>{webhook.url}</Breakable>
                  </Address>
                ),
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
                cell: (webhook) => <LastDelivery webhook={webhook} />,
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
      {dialog.value && (
        <NewWebhook
          onClose={dialog.close}
          onMade={(webhook, fresh) => {
            setNote(t('app.webhooks.created'));
            setSecret(fresh);
            focusRow(SECRET);
            paged.add(webhook);
          }}
        />
      )}
    </Page>
  );
}

function NewWebhook(props: { onClose(): void; onMade(webhook: WebhookOut, secret: string): void }) {
  const { library } = useClients();
  const choices = useWebhookChoices();
  return (
    <WebhookDialog
      choices={choices}
      onClose={props.onClose}
      onSend={async (values) => {
        const { secret, ...webhook } = await unwrap(library.POST('/v1/webhooks', { body: values }));
        props.onMade(webhook, secret);
      }}
    />
  );
}

/**
 * How often the page looks for the ping it sent, and for how long: its delivery is a job, mostly done in a moment, but
 * a receiver that doesn't answer is given up to a minute (`MAX_TIMEOUT` of the library's `service/delivery.py`), and a
 * worker beside the server a few seconds to begin.
 */
const PING_SOON = { every: 1000, until: 15_000 };
const PING_LATER = { every: 3000, until: 90_000 };

/** `awaited`: the message of a ping just sent; it is looked for until it is among the attempts, which then show it. */
function Attempts(props: { webhook: WebhookOut; awaited: string | null }) {
  const { t, tag, zone } = useI18n();
  const { library } = useClients();
  const paged = usePaged(
    (cursor, signal) =>
      unwrap(
        library.GET('/v1/webhooks/{webhook_id}/attempts', {
          params: {
            path: { webhook_id: props.webhook.id },
            query: { limit: ATTEMPTS_PAGE, ...(cursor ? { cursor } : {}) },
          },
          signal,
        }),
      ),
    [library, props.webhook.id],
    (row) => row.id,
  );
  const when = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'medium', timeZone: zone });
  const { awaited } = props;
  const webhookId = props.webhook.id;
  // A new function each time it is rendered: the search for the ping is not to start again for that.
  const reload = useRef(paged.reload);
  reload.current = paged.reload;
  const ping = awaited === null ? undefined : paged.items?.find((row) => row.message_id === awaited);
  const arrived = useRef<HTMLTableRowElement>(null);
  const [late, setLate] = useState<string | null>(null); // the ping no longer looked for

  // Looked for aside, so that the table isn't emptied each time: it is read again once the ping is there.
  useEffect(() => {
    if (awaited === null) return;
    const gone = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const began = Date.now();
    const look = async () => {
      const params = { path: { webhook_id: webhookId }, query: { limit: ATTEMPTS_PAGE } };
      const there = await unwrap(
        library.GET('/v1/webhooks/{webhook_id}/attempts', { params, signal: gone.signal }),
      ).then(
        (page) => page.items.some((row) => row.message_id === awaited),
        () => true, // the table's own read says why it can't be read
      );
      if (gone.signal.aborted) return;
      const waited = Date.now() - began;
      if (there) reload.current();
      else if (waited > PING_LATER.until) setLate(awaited);
      else timer = setTimeout(() => void look(), (waited < PING_SOON.until ? PING_SOON : PING_LATER).every);
    };
    void look();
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
    if (!ping) return t(late === awaited ? 'app.webhooks.pingLate' : 'app.webhooks.pinged');
    return ping.succeeded
      ? t('app.webhooks.pingDelivered')
      : t('app.webhooks.pingFailed', { result: resultOf(ping, t) });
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
          <Empty title={t(nothingSent(props.webhook))} />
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
                <ListCell label={t('app.webhooks.column.result')}>{resultOf(row, t)}</ListCell>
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
  const choices = useWebhookChoices();
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState<WebhookOut | null>(null);
  const [gone, setGone] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [awaited, setAwaited] = useState<string | null>(null);
  const rotating = useRef(false);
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

  /** A refusal of a ping or a rotation; a 404 means the webhook is gone. */
  const refuse = (error: unknown) => {
    const found = problemOf(error);
    if (found.handled) return;
    if (found.problem.status === 404) setGone(true);
    else setProblem(found.problem);
  };

  const save = async (stored: WebhookOut, values: WebhookValues) => {
    const changes = webhookChanges(stored, values);
    if (Object.keys(changes).length === 0) {
      setNote(t('app.admin.unchanged'));
      return;
    }
    try {
      setSaved(
        await unwrap(
          library.PATCH('/v1/webhooks/{webhook_id}', { params: { path: { webhook_id: stored.id } }, body: changes }),
        ),
      );
      setNote(t('app.admin.saved'));
    } catch (error) {
      if (problemOf(error).problem.status !== 404) throw error;
      setGone(true);
    }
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

  return (
    <Page
      title={webhook?.url ?? t('app.admin.webhooks')}
      subtitle={webhook?.description}
      actions={
        webhook && (
          <Button
            onClick={() => {
              setEditing(true);
              setNote(null);
              setProblem(null);
            }}
          >
            {t('app.webhooks.edit')}
          </Button>
        )
      }
    >
      {all}
      <StatusLine>{note}</StatusLine>
      {problem && (
        <Lead>
          <Notice kind="error">{translator.formatProblem(problem)}</Notice>
        </Lead>
      )}
      {secret && <NewSecret label={t('app.webhooks.secret')} value={secret} note={t('app.webhooks.shownOnce')} />}
      <Loaded
        loading={(read.loading && !webhook) || choices.loading}
        problem={read.problem ?? choices.problem}
        reload={() => {
          read.reload();
          choices.reload();
        }}
      >
        {webhook && choices.workspaces && (
          <>
            <Box sx={{ mt: 2 }}>
              <Sends webhook={webhook} workspaces={choices.workspaces} />
            </Box>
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
            <Attempts webhook={webhook} awaited={awaited} />
          </>
        )}
      </Loaded>
      {editing && webhook && (
        <WebhookDialog
          webhook={webhook}
          choices={choices}
          onClose={() => setEditing(false)}
          onSend={(values) => save(webhook, values)}
        />
      )}
    </Page>
  );
}

/** What a webhook sends, from where, and whether it does now. */
function Sends(props: { webhook: WebhookOut; workspaces: readonly { id: string; name: string }[] }) {
  const { t } = useI18n();
  const names = useEventNames();
  const { webhook } = props;
  /** The events by their kind, in the order they are kept. */
  const kinds = new Map<string, string[]>();
  for (const pattern of webhook.events) {
    const [kind = pattern, action] = pattern.split(/\.(.*)/);
    kinds.set(kind, [
      ...(kinds.get(kind) ?? []),
      action === '*' ? t('app.webhooks.allEvents') : names.action(action ?? ''),
    ]);
  }
  const workspaces = webhook.workspace_ids.map(
    (id) => props.workspaces.find((item) => item.id === id)?.name ?? t('app.webhooks.unseenWorkspace'),
  );
  return (
    <Facts>
      <dt>{t('app.webhooks.events')}</dt>
      {webhook.events.includes('*') ? (
        <dd>{t('app.webhooks.everyEvent')}</dd>
      ) : (
        [...kinds].map(([kind, actions]) => (
          <dd key={kind}>
            {names.kind(kind)}: {actions.join(', ')}
          </dd>
        ))
      )}
      <dt>{t('app.webhooks.workspaces')}</dt>
      <dd>{workspaces.length === 0 ? t('app.webhooks.workspaceMode.all') : [...new Set(workspaces)].join(', ')}</dd>
      <dt>{t('app.webhooks.privateColumn')}</dt>
      <dd>{t(webhook.include_private ? 'app.yes' : 'app.no')}</dd>
      <dt>{t('app.webhooks.active')}</dt>
      <dd>{t(webhook.active ? 'app.yes' : 'app.no')}</dd>
    </Facts>
  );
}
