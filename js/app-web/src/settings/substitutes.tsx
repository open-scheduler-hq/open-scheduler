/**
 * The substitutes of an organization (`/o/<id>/settings/substitutes`, M8 spec §3.3): who approves for whom while
 * they're away, in one workspace or all, from a day to a day (both included, in each workspace's zone). A member sees
 * the rows naming them, either side, and adds their own: a colleague with an account, by name, among the people they can
 * see; anyone else by their exact email (the app's member lookup: the address goes in a request's body, never a URL). An
 * admin also chooses whose rows they see and add, and picks from everyone. Rows have no edit: delete one (after a question) and add another. Rows that ended before today (in the
 * person's zone) hide behind "Show ended". The note says who reads it: both people and the administrators who may
 * manage the row.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { ApiClient, Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { useParams } from 'react-router';
import { type PeopleFound, PersonPicker, PICKER_PAGE } from '../admin/person-picker';
import { formProblem } from '../admin/refusal';
import { useTenantAdmin } from '../admin/use-me';
import { problemOf, unwrap } from '../api/problems';
import type { PersonOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { dateIn } from '../pages/workspace-today';
import { RESOURCES_PAGE } from '../reads/names';
import { readAll } from '../reads/pages';
import { Rows } from '../reads/rows';
import { useClients, useSignedIn } from '../session/session';
import { AddButton, useHolds } from '../ui/add-button';
import { ConfirmButton } from '../ui/confirm-button';
import { DayField } from '../ui/day-field';
import { Empty } from '../ui/empty';
import { Field, SelectField, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { SettingText } from './row';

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

/** The colleagues a member can see who have an account, by name. None when they can't be read: then by email. */
async function readColleagues(library: ApiClient, me: string, signal: AbortSignal): Promise<PersonOut[]> {
  const names = new Map<string, string>();
  try {
    for (const { user_id, name } of await readAll((cursor) =>
      unwrap(
        library.GET('/v1/resources', {
          params: { query: { limit: RESOURCES_PAGE, ...(cursor ? { cursor } : {}) } },
          signal,
        }),
      ),
    )) {
      if (user_id && user_id !== me) names.set(user_id, name);
    }
  } catch {
    return [];
  }
  return [...names].map(([id, display_name]) => ({ id, display_name }));
}

export function SubstitutesPage() {
  const { t, translator, tag } = useI18n();
  const { org = '' } = useParams();
  const { library, app } = useClients();
  const { session } = useSignedIn();
  const { admin, problem: unknown } = useTenantAdmin(org);
  const [whose, setWhose] = useState<PersonOut | null>(null);
  // How the open form names the stand-in: by name where the person can see colleagues, else by email.
  const [adding, setAdding] = useState<'email' | 'name' | null>(null);
  const [substitute, setSubstitute] = useState<PersonOut | null>(null);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const [showEnded, setShowEnded] = useState(false);
  const rows = useApi((signal) => readRows(library, whose?.id ?? null, signal), [library, whose?.id]);
  const workspaces = useApi((signal) => readWorkspaces(library, signal), [library]);
  // Not for an admin, who picks from everyone; null until that is known.
  const colleagues = useApi(
    async (signal) =>
      admin || (admin === null && unknown === null) ? null : readColleagues(library, session.user.id, signal),
    [library, session.user.id, admin, unknown],
  );
  const known = colleagues.data ?? [];
  const byName = admin === true || known.length > 0;
  const among = async (query: string): Promise<PeopleFound> => {
    const wanted = query.toLocaleLowerCase(tag);
    const found = known.filter((person) => person.display_name.toLocaleLowerCase(tag).includes(wanted));
    return { people: found.slice(0, PICKER_PAGE), more: found.length > PICKER_PAGE };
  };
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

  const ask = (by: 'email' | 'name') => {
    setSubstitute(null);
    setAdding(by);
  };

  const today = dateIn(translator.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const all = (rows.data?.items ?? []).filter((item) => !gone.has(item.id));
  const ended = all.filter((item) => item.end < today).length;
  const items = showEnded ? all : all.filter((item) => item.end >= today);
  const holds = useHolds(rows.data && items);
  const none = !rows.loading && rows.problem === null && items.length === 0;
  // Not before it's known how the form can ask: by name, or, when neither can be read, by email.
  const start = !adding && (admin || colleagues.data) && (
    <AddButton onClick={() => ask(byName ? 'name' : 'email')}>{t('app.substitutes.add')}</AddButton>
  );
  return (
    <Page title={t('app.settings.substitutes')} subtitle={t('app.substitutes.intro')} actions={holds && start}>
      <Stack>
        {admin && (
          <Box sx={{ maxWidth: '28rem' }}>
            <PersonPicker label={t('app.substitutes.whose')} onPick={(person) => setWhose(person)} />
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: 1 }}>
              <Typography role="status" variant="body2" sx={{ color: 'text.secondary' }}>
                {whose ? t('app.substitutes.showing', { name: whose.display_name }) : t('app.substitutes.showingMine')}
              </Typography>
              {whose && (
                <Button size="small" onClick={() => setWhose(null)}>
                  {t('app.substitutes.mine')}
                </Button>
              )}
            </Box>
          </Box>
        )}
        {refusal && <Notice kind="error">{translator.formatProblem(refusal)}</Notice>}
        {adding && (
          <Card sx={{ p: 2.5 }}>
            <Form
              onSubmit={add}
              submit={t('app.save')}
              codeFields={{ 'substitute.self': ['email', 'substitute'], 'substitute.no_view': 'workspace' }}
              actions={<Button onClick={() => setAdding(null)}>{t('app.cancel')}</Button>}
            >
              {adding === 'name' ? (
                <div data-field="substitute">
                  <PersonPicker
                    label={t('app.substitutes.substitute')}
                    onPick={(person) => setSubstitute(person)}
                    {...(admin ? {} : { search: among })}
                  />
                  {substitute && (
                    <Typography variant="body2" sx={{ mt: 0.75, color: 'text.secondary' }}>
                      {t('app.substitutes.chosen', { name: substitute.display_name })}
                    </Typography>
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
              {byName && (
                <div>
                  <Button
                    variant="text"
                    color="primary"
                    size="small"
                    sx={{ ml: -1.25 }}
                    onClick={() => ask(adding === 'name' ? 'email' : 'name')}
                  >
                    {t(adding === 'name' ? 'app.substitutes.byEmail' : 'app.substitutes.byName')}
                  </Button>
                </div>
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
          </Card>
        )}
        <Loaded loading={rows.loading} problem={rows.problem} reload={rows.reload}>
          {none ? (
            !adding && <Empty title={t('app.substitutes.none')} action={start} />
          ) : (
            <Rows>
              {items.map((item) => (
                <li key={item.id}>
                  <SettingText
                    title={t('app.substitutes.row', {
                      substitute: nameOf(item.substitute_id),
                      user: nameOf(item.user_id),
                    })}
                  >
                    <span>{workspaceName(item.workspace_id)}</span>
                    <span>{t('app.substitutes.days', { start: day(item.start), end: day(item.end) })}</span>
                    {'note' in item && item.note && <span>{item.note}</span>}
                  </SettingText>
                  <ConfirmButton
                    label={t('app.delete')}
                    confirm={t('app.substitutes.deleteConfirm')}
                    onConfirm={() => void remove(item.id)}
                  />
                </li>
              ))}
            </Rows>
          )}
          {ended > 0 && (
            <div>
              <Button variant="text" onClick={() => setShowEnded((value) => !value)}>
                {showEnded ? t('app.substitutes.hideEnded') : t('app.substitutes.showEnded', { count: ended })}
              </Button>
            </div>
          )}
        </Loaded>
      </Stack>
    </Page>
  );
}

const Stack = styled('div')({ display: 'grid', gap: 20 });
