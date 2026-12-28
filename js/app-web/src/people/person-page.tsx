/**
 * A person's page (`/o/<id>/people/<person>`, M10 spec §4.1, §4.2): what the server sends of them, the person themself
 * their own private fields too; their working week; their leave allowances, where Leave is added; their account;
 * removing them. "Edit" opens a dialog with the details, for a people manager all of them, for a planner some; the week
 * has one of its own. The products plugin's texts are loaded, so its refusals read as sentences.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import { fieldValueText } from '@open-scheduler/core';
import { Fragment, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { StatusLine } from '../admin/status-line';
import { problemOf, unwrap } from '../api/problems';
import type { Person, ResourceTypeOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { LeaveAllowances } from '../products/leave/allowances';
import { useStatus } from '../products/parts/section';
import { Facts } from '../reads/describe';
import type { KeptSearch } from '../routing/kept-search';
import { useClients } from '../session/session';
import { BackLink } from '../ui/back-link';
import { ConfirmButton } from '../ui/confirm-button';
import { Empty } from '../ui/empty';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { Tag } from '../ui/tag';
import { AccountSection } from './account';
import { canInvite, canPlan, canWritePeople, useDirectory } from './directory';
import { Part } from './parts';
import { PersonDialog, usePersonName } from './person-form';
import { fieldLabel, usePersonType } from './person-type';
import { WorkingWeek } from './working-week';

/** Who they are, and beside it, where there is room, what follows from it: their week, their leave, their account. */
const Columns = styled('div')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  [theme.breakpoints.up('lg')]: {
    gridTemplateColumns: 'minmax(0, 28rem) minmax(0, 40rem)',
    columnGap: 56,
    alignItems: 'start',
    '& > :last-child > :not(* + *)': { marginTop: 0 },
  },
}));

/** How People was narrowed when the person was opened there: their page leads back to it so. */
export interface FromList extends KeptSearch {
  /** The list's query (routing/dialog-address.ts). */
  list?: string;
}

export function PersonPage() {
  const { t, translator } = useI18n();
  const { org = '', person: id = '' } = useParams();
  usePlugins(org);
  const { products, app } = useClients();
  const navigate = useNavigate();
  const { state } = useLocation();
  const directory = useDirectory();
  const manage = canWritePeople(directory);
  const plan = canPlan(directory);
  const inviting = canInvite(directory);
  const type = usePersonType();
  const read = useApi(
    (signal) =>
      unwrap(products.GET('/v1/plugins/products/people/{person_id}', { params: { path: { person_id: id } }, signal })),
    [products, id],
  );
  const locations = useApi((signal) => unwrap(products.GET('/v1/plugins/products/locations', { signal })), [products]);
  const invitations = useApi(
    async (signal) =>
      inviting ? (await unwrap(app.GET('/v1/organization/people-invitations', { signal }))).items : [],
    [app, inviting],
  );
  // The person as the last answer gave them: a save's or a link's answer replaces what was read.
  const [answer, setAnswer] = useState<Person | null>(null);
  const [round, setRound] = useState(0);
  const [saves, setSaves] = useState(0); // those of the two dialogs
  const [editing, setEditing] = useState(false);
  const status = useStatus();
  const person = answer?.id === id ? answer : (read.data ?? null);
  const pending = (invitations.data ?? []).find((item) => item.person_id === id) ?? null;
  const base = `/o/${encodeURIComponent(org)}`;
  const from = state as FromList | null;
  const list = from?.list ? `${base}/people?${from.list}` : `${base}/people`;
  const back: KeptSearch = from?.search ? { search: from.search } : {};

  if (read.problem?.code === 'products.not_a_person' || read.problem?.status === 404) {
    return (
      <Page title={t('app.people.title')} wide>
        <Empty
          title={t('app.people.notAPerson')}
          action={
            <Button component={Link} to={`${base}/people`}>
              {t('app.people.backToList')}
            </Button>
          }
        />
      </Page>
    );
  }

  const changed = (next: Person, text: string | null) => {
    setAnswer(next);
    setRound((value) => value + 1);
    if (text !== null) setSaves((value) => value + 1);
    // The focus goes back to the button that opened the dialog.
    status.say(text);
  };
  const remove = async () => {
    if (!person) return;
    status.say(null);
    try {
      // Read now, not taken from the page: one not read there yet would outlive the person, and still let them join.
      const open = inviting
        ? (await unwrap(app.GET('/v1/organization/people-invitations'))).items.filter((item) => item.person_id === id)
        : [];
      for (const invitation of open) {
        try {
          await unwrap(
            app.DELETE('/v1/organization/people-invitations/{invitation_id}', {
              params: { path: { invitation_id: invitation.id } },
            }),
          );
        } catch (error) {
          if (problemOf(error).problem?.code !== 'invitation.not_found') throw error;
        }
      }
      const done = await unwrap(
        products.POST('/v1/plugins/products/people/{person_id}/remove', {
          params: { path: { person_id: person.id } },
        }),
      );
      if (done.outcome === 'deleted') {
        navigate(list, { state: { ...back, note: t('app.people.removed') } });
        return;
      }
      setAnswer(null);
      status.say(t('app.people.keptFormer'), true);
      read.reload();
      invitations.reload();
    } catch (error) {
      status.refuse(error);
    }
  };

  return (
    <Page
      title={person?.name ?? t('app.people.title')}
      subtitle={person?.former && <Tag>{t('app.people.former')}</Tag>}
      actions={person && (manage || plan) && <Button onClick={() => setEditing(true)}>{t('app.people.edit')}</Button>}
      wide
    >
      <BackLink to={list} state={back}>
        {t('app.people.backToList')}
      </BackLink>
      <Loaded loading={read.loading && !person} problem={read.problem} reload={read.reload}>
        {person && (
          <>
            <StatusLine ref={status.line}>{status.note}</StatusLine>
            {/* Someone who has just added themself (new-person.tsx); until their account is linked after all. */}
            {state?.unlinked === true && !person.user_id && (
              <Box sx={{ mb: 2 }}>
                <Notice kind="error">{t('app.people.me.unlinked')}</Notice>
              </Box>
            )}
            {status.refusal && (
              <Box sx={{ mb: 2 }}>
                <Notice kind="error" ref={status.alert} tabIndex={-1}>
                  {translator.formatProblem(status.refusal)}
                </Notice>
              </Box>
            )}
            <Columns>
              <div>
                <Loaded
                  loading={!type.data || !locations.data}
                  problem={type.problem ?? locations.problem}
                  reload={() => {
                    type.reload();
                    locations.reload();
                  }}
                >
                  {type.data && locations.data && (
                    <Details person={person} type={type.data} locations={locations.data.items} />
                  )}
                </Loaded>
              </div>
              <div>
                <WorkingWeek
                  person={person}
                  manage={manage}
                  onSaved={(next) => changed(next, t('app.people.weekSaved'))}
                />
                <LeaveAllowances
                  key={`leave:${person.id}:${round}`}
                  person={person}
                  location={locations.data?.items.find((item) => item.id === person.location_id)?.name ?? null}
                />
                {(manage || inviting) && (
                  <AccountSection
                    // Not drawn anew by a change of its own, as the others are: it says itself what that did.
                    key={`account:${person.id}:${saves}`}
                    person={person}
                    manage={manage}
                    invite={inviting}
                    pending={pending}
                    onChanged={(next) => changed(next, null)}
                    onInvitations={() => {
                      // An invitation answered meanwhile may have linked the person: read both again.
                      invitations.reload();
                      setAnswer(null);
                      read.reload();
                    }}
                  />
                )}
                {manage && !person.former && (
                  <Part>
                    <ConfirmButton
                      label={t('app.people.remove')}
                      confirm={t('app.people.removeName', { name: person.name })}
                      question={t('app.people.removeQuestion')}
                      onConfirm={() => void remove()}
                    />
                  </Part>
                )}
              </div>
            </Columns>
            {editing && (
              <PersonDialog
                title={t('app.editNamed', { name: person.name })}
                submit={t('app.people.save')}
                person={person}
                type={type.data}
                locations={locations.data?.items}
                all={manage}
                reading={{
                  loading: !type.data || !locations.data,
                  problem: type.problem ?? locations.problem,
                  reload: () => {
                    type.reload();
                    locations.reload();
                  },
                }}
                onSubmit={async (body) => {
                  const next = await unwrap(
                    products.PATCH('/v1/plugins/products/people/{person_id}', {
                      params: { path: { person_id: person.id } },
                      body,
                    }),
                  );
                  changed(next, t('app.people.saved'));
                }}
                onClose={() => setEditing(false)}
              />
            )}
          </>
        )}
      </Loaded>
    </Page>
  );
}

/** Their details, the fields the server sent that have a value; the manager by name. */
function Details(props: { person: Person; type: ResourceTypeOut; locations: readonly { id: string; name: string }[] }) {
  const { t, tag } = useI18n();
  const { person, type } = props;
  const { manager } = person.fields;
  const managerName = usePersonName(typeof manager === 'string' ? manager : null);
  const textOf = (def: ResourceTypeOut['field_defs'][number], value: unknown): string => {
    if (def.key === 'location') return props.locations.find((item) => item.id === value)?.name ?? '';
    if (def.key === 'manager') return managerName ?? '';
    return fieldValueText(def, value, tag);
  };
  const rows = type.field_defs
    .map((def) => ({
      key: def.key,
      label: fieldLabel(type, def.key, t),
      text: textOf(def, person.fields[def.key]),
    }))
    .filter((row) => row.text !== '');
  return (
    <Facts>
      {rows.map((row) => (
        <Fragment key={row.key}>
          <dt>{row.label}</dt>
          <dd>{row.text}</dd>
        </Fragment>
      ))}
    </Facts>
  );
}
