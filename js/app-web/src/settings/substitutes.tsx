/**
 * The substitutes of an organization (`/o/<id>/settings/substitutes`, M8 spec §3.3): who approves for whom while
 * they're away, in one workspace or all, from a day to a day (both included, in each workspace's zone). A member sees
 * the rows naming them, either side, and adds their own by a colleague's exact email (the app's member lookup: the
 * address goes in a request's body, never a URL). An admin also chooses whose rows they see and add, and picks people
 * by name. Rows have no edit: delete one (after a question) and add another. Rows that ended before today (in the
 * person's zone) hide behind "Show ended". The note says who reads it: both people and the administrators who may
 * manage the row.
 */
import type { ApiClient, Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { useParams } from 'react-router';
import { PersonPicker } from '../admin/person-picker';
import { formProblem } from '../admin/refusal';
import { useTenantAdmin } from '../admin/use-me';
import { problemOf, unwrap } from '../api/problems';
import type { PersonOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { dateIn } from '../pages/workspace-today';
import { readAll } from '../reads/pages';
import { useClients, useSignedIn } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { DayField } from '../ui/day-field';
import { Field, SelectField, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';

const EVERYWHERE = '';

async function readRows(library: ApiClient, user: string | null, signal: AbortSignal) {
  const users: Record<string, string> = {};
  const items = await readAll(async (cursor) => {
    const query = { limit: 200, ...(user ? { user } : {}), ...(cursor ? { cursor } : {}) };
    const page = await unwrap(library.GET('/v1/approval-substitutes', { params: { query }, signal }));
    Object.assign(users, page.users ?? {});
    return page;
  });
  return { items, users };
}

async function readWorkspaces(library: ApiClient, signal: AbortSignal) {
  return readAll((cursor) =>
    unwrap(library.GET('/v1/workspaces', { params: { query: { limit: 200, ...(cursor ? { cursor } : {}) } }, signal })),
  );
}

export function SubstitutesPage() {
  const { t, translator, tag } = useI18n();
  const { org = '' } = useParams();
  const { library, app } = useClients();
  const { session } = useSignedIn();
  const { admin } = useTenantAdmin(org);
  const [whose, setWhose] = useState<PersonOut | null>(null);
  // How the open form names the substitute, as it was opened: whether the person is an admin may be known only later,
  // and what they typed stays.
  const [adding, setAdding] = useState<'email' | 'name' | null>(null);
  const [substitute, setSubstitute] = useState<PersonOut | null>(null);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const [showEnded, setShowEnded] = useState(false);
  const rows = useApi((signal) => readRows(library, whose?.id ?? null, signal), [library, whose?.id]);
  const workspaces = useApi((signal) => readWorkspaces(library, signal), [library]);
  const days = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeZone: 'UTC' });
  const day = (date: string) => days.format(new Date(`${date}T00:00:00Z`));
  const names = rows.data?.users ?? {};
  const nameOf = (id: string) =>
    names[id] ?? (id === session.user.id ? session.user.display_name || session.user.email : id);
  // Empty while the workspaces are read: only then is one not among them unknown.
  const workspaceName = (id: string | null | undefined) =>
    id
      ? (workspaces.data?.find((workspace) => workspace.id === id)?.name ??
        (workspaces.loading ? '' : t('app.names.unknown')))
      : t('app.substitutes.everywhere');

  const add = async (data: FormData) => {
    let substituteId = substitute?.id ?? null;
    if (adding === 'email') {
      const email = String(data.get('email') ?? '').trim();
      if (!email) throw formProblem([{ path: ['email'], code: 'app.substitutes.emailNeeded' }]);
      try {
        substituteId = (await unwrap(app.POST('/v1/organization/member-lookup', { body: { email } }))).id;
      } catch (error) {
        if (problemOf(error).problem.status === 404) {
          throw formProblem([{ path: ['email'], code: 'app.substitutes.notFound' }]);
        }
        throw error;
      }
    }
    if (!substituteId) throw formProblem([{ path: ['substitute'], code: 'app.substitutes.substituteNeeded' }]);
    const workspace = String(data.get('workspace') ?? EVERYWHERE);
    const note = String(data.get('note') ?? '').trim();
    const body = {
      ...(whose ? { user_id: whose.id } : {}),
      substitute_id: substituteId,
      workspace_id: workspace === EVERYWHERE ? null : workspace,
      start: String(data.get('start') ?? ''),
      end: String(data.get('end') ?? ''),
      note: note || null,
    };
    await unwrap(library.POST('/v1/approval-substitutes', { body }));
    setAdding(null);
    setSubstitute(null);
    rows.reload();
  };

  const remove = async (id: string) => {
    setRefusal(null);
    try {
      await unwrap(
        library.DELETE('/v1/approval-substitutes/{approval_substitute_id}', {
          params: { path: { approval_substitute_id: id } },
        }),
      );
      setGone((before) => new Set([...before, id]));
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    }
  };

  const today = dateIn(translator.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const all = (rows.data?.items ?? []).filter((item) => !gone.has(item.id));
  const ended = all.filter((item) => item.end < today).length;
  const items = showEnded ? all : all.filter((item) => item.end >= today);
  return (
    <Page title={t('app.settings.substitutes')}>
      <p>{t('app.substitutes.intro')}</p>
      {admin && (
        <div className="substitutes-whose">
          <PersonPicker label={t('app.substitutes.whose')} onPick={(person) => setWhose(person)} />
          <p className="list-note" role="status">
            {whose ? t('app.substitutes.showing', { name: whose.display_name }) : t('app.substitutes.showingMine')}
            {whose && (
              <>
                {' '}
                <button type="button" className="button" onClick={() => setWhose(null)}>
                  {t('app.substitutes.mine')}
                </button>
              </>
            )}
          </p>
        </div>
      )}
      {refusal && (
        <p className="notice problem" role="alert">
          {translator.formatProblem(refusal)}
        </p>
      )}
      {adding ? (
        <Form
          onSubmit={add}
          submit={t('app.save')}
          codeFields={{ 'substitute.self': ['email', 'substitute'], 'substitute.no_view': 'workspace' }}
          actions={
            <button type="button" className="button" onClick={() => setAdding(null)}>
              {t('app.cancel')}
            </button>
          }
        >
          {adding === 'name' ? (
            <div data-field="substitute">
              <PersonPicker label={t('app.substitutes.substitute')} onPick={(person) => setSubstitute(person)} />
              {substitute && (
                <p className="list-note">{t('app.substitutes.chosen', { name: substitute.display_name })}</p>
              )}
            </div>
          ) : (
            <Field
              name="email"
              type="email"
              label={t('app.substitutes.email')}
              hint={t('app.substitutes.emailHint')}
              autoComplete="off"
              maxLength={320}
            />
          )}
          <SelectField
            name="workspace"
            label={t('app.substitutes.workspace')}
            defaultValue={EVERYWHERE}
            options={[
              { value: EVERYWHERE, label: t('app.substitutes.everywhere') },
              ...(workspaces.data ?? []).map((workspace) => ({ value: workspace.id, label: workspace.name })),
            ]}
          />
          <DayField name="start" label={t('app.substitutes.start')} required />
          <DayField name="end" label={t('app.substitutes.end')} required />
          <TextAreaField
            name="note"
            label={t('app.substitutes.note')}
            hint={t('app.substitutes.noteHint')}
            maxLength={500}
            rows={2}
          />
        </Form>
      ) : (
        <button type="button" className="button primary" onClick={() => setAdding(admin ? 'name' : 'email')}>
          {t('app.substitutes.add')}
        </button>
      )}
      <Loaded loading={rows.loading} problem={rows.problem} reload={rows.reload}>
        {ended > 0 && (
          <p>
            <button type="button" className="button" onClick={() => setShowEnded((value) => !value)}>
              {showEnded ? t('app.substitutes.hideEnded') : t('app.substitutes.showEnded', { count: ended })}
            </button>
          </p>
        )}
        {items.length === 0 ? (
          <p>{t('app.substitutes.none')}</p>
        ) : (
          <ul className="settings-list">
            {items.map((item) => (
              <li key={item.id} className="settings-row">
                <div className="settings-row-main">
                  <strong>
                    {t('app.substitutes.row', { substitute: nameOf(item.substitute_id), user: nameOf(item.user_id) })}
                  </strong>
                  <p className="settings-meta">
                    <span>{workspaceName(item.workspace_id)}</span>
                    <span>{t('app.substitutes.days', { start: day(item.start), end: day(item.end) })}</span>
                    {'note' in item && item.note && <span>{item.note}</span>}
                  </p>
                </div>
                <ConfirmButton
                  label={t('app.delete')}
                  confirm={t('app.substitutes.deleteConfirm')}
                  onConfirm={() => void remove(item.id)}
                />
              </li>
            ))}
          </ul>
        )}
      </Loaded>
    </Page>
  );
}
