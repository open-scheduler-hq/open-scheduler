/**
 * The instance's organizations (`/admin/organizations`): searched and paged, each with its
 * members, auto-join domains and when it was made; "New organization" makes one with its first owner (a user, or an
 * email whose invitation link shows once, on the page); each can be renamed, get auto-join domains (one per line) and
 * get an owner (how an organization whose admins are gone gets one back). Each is a dialog over the list. Every write
 * goes through the confirmation; one the admin now owns rereads the session (it joins the switcher).
 */
import Button from '@mui/material/Button';
import { useMemo, useRef, useState } from 'react';
import { unwrap } from '../api/problems';
import type { InstanceOrganizationOut } from '../api/types';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useClients, useSession, useSignedIn } from '../session/session';
import { useConfirm } from '../settings/confirm';
import { AddButton, useHolds } from '../ui/add-button';
import { Field, TextAreaField } from '../ui/field';
import { useFocusRow } from '../ui/focus-row';
import { FormDialog } from '../ui/form-dialog';
import { Loaded, ShowMore } from '../ui/loaded';
import { Page } from '../ui/page';
import { AdminList, RowActions } from './list';
import { NewSecret, SECRET } from './new-secret';
import { OwnerFields, ownerOf, useOwnerChoice } from './owner-fields';
import { SearchBox } from './search';
import { StatusLine } from './status-line';

export const ORGANIZATIONS_PAGE = 50;

/** The lines of `text`, trimmed, without the empty ones. */
export function linesOf(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

type Owner = { user_id: string } | { email: string };

type Editing = { what: 'rename' | 'domains' | 'owner'; organization: InstanceOrganizationOut };

export function InstanceOrganizationsPage() {
  const { t, tag, zone } = useI18n();
  const { app } = useClients();
  const { session } = useSignedIn();
  const { reload } = useSession();
  const [query, setQuery] = useState('');
  const paged = usePaged<InstanceOrganizationOut>(
    (cursor, signal) =>
      unwrap(
        app.GET('/v1/instance/organizations', {
          params: {
            query: { limit: ORGANIZATIONS_PAGE, ...(query ? { q: query } : {}), ...(cursor ? { cursor } : {}) },
          },
          signal,
        }),
      ),
    [app, query],
    (organization) => organization.id,
  );
  const [making, setMaking] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [made, setMade] = useState<{ email: string; link: string } | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const shown = useMemo(() => ({ items: paged.items, made }), [paged.items, made]);
  const focusRow = useFocusRow(shown, statusLine);
  const dates = new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium' });

  /** After an owner is given: the link to show, and the session reread when the admin is the owner. */
  const owned = (owner: Owner, link: string | null | undefined) => {
    const given = 'email' in owner && link ? { email: owner.email, link } : null;
    setMade(given);
    if (given) focusRow(SECRET);
    if ('user_id' in owner && owner.user_id === session.user.id) void reload();
  };

  const holds = useHolds(paged.items, query !== '');
  const start = (
    <AddButton
      onClick={() => {
        setMaking(true);
        setNote(null);
      }}
    >
      {t('app.organizations.new')}
    </AddButton>
  );
  return (
    <Page title={t('app.instance.organizations')} actions={holds && start}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      {made && (
        <NewSecret
          label={t('app.organizations.ownerLink', { email: made.email })}
          value={made.link}
          note={t('app.organizations.ownerLinkNote')}
        />
      )}
      <SearchBox label={t('app.organizations.search')} onSearch={setQuery} />
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        <AdminList<InstanceOrganizationOut>
          caption={t('app.instance.organizations')}
          empty={query ? t('app.organizations.noneFound') : t('app.organizations.none')}
          start={query ? undefined : start}
          rows={paged.items ?? []}
          rowKey={(organization) => organization.id}
          columns={[
            {
              key: 'name',
              label: t('app.organizations.name'),
              cell: (organization) => <strong>{organization.name}</strong>,
            },
            {
              key: 'members',
              label: t('app.organizations.members'),
              cell: (organization) => String(organization.members),
            },
            {
              key: 'domains',
              label: t('app.organizations.domains'),
              cell: (organization) => organization.auto_join_domains.join(', '),
            },
            {
              key: 'created',
              label: t('app.organizations.createdAt'),
              cell: (organization) => dates.format(new Date(organization.created_at)),
            },
          ]}
          actions={(organization) => (
            <RowActions name={organization.name}>
              {(['rename', 'domains', 'owner'] as const).map((what) => (
                <Button
                  key={what}
                  onClick={() => {
                    setNote(null);
                    setEditing({ what, organization });
                  }}
                >
                  {t(`app.organizations.${what}`)}
                </Button>
              ))}
            </RowActions>
          )}
        />
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
      {making && (
        <NewOrganization
          onClose={() => setMaking(false)}
          onMade={(organization, owner, link) => {
            setNote(t('app.organizations.created', { name: organization.name }));
            focusRow(organization.id);
            paged.add(organization);
            owned(owner, link);
          }}
        />
      )}
      {editing?.what === 'owner' && (
        <NewOwner
          organization={editing.organization}
          onClose={() => setEditing(null)}
          onGiven={(owner, link) => {
            setNote(link ? null : t('app.organizations.ownerAdded', { organization: editing.organization.name }));
            owned(owner, link);
          }}
        />
      )}
      {editing && editing.what !== 'owner' && (
        <ChangeOrganization
          what={editing.what}
          organization={editing.organization}
          onClose={() => setEditing(null)}
          onSaved={(organization) => {
            if (organization) paged.replace(organization);
            setNote(t(organization ? 'app.admin.saved' : 'app.admin.unchanged'));
          }}
        />
      )}
    </Page>
  );
}

function NewOrganization(props: {
  onClose(): void;
  onMade(organization: InstanceOrganizationOut, owner: Owner, link: string | null | undefined): void;
}) {
  const { t } = useI18n();
  const { app } = useClients();
  const confirm = useConfirm();
  const choice = useOwnerChoice();
  const create = async (data: FormData) => {
    const owner = ownerOf(choice, data);
    const name = String(data.get('name') ?? '').trim();
    const { link, ...organization } = await confirm(() =>
      unwrap(app.POST('/v1/instance/organizations', { body: { name, owner } })),
    );
    props.onMade(organization, owner, link);
  };
  return (
    <FormDialog
      title={t('app.organizations.new')}
      submit={t('app.organizations.create')}
      onClose={props.onClose}
      onSubmit={create}
    >
      <Field name="name" label={t('app.organizations.name')} required maxLength={200} autoComplete="off" />
      <OwnerFields choice={choice} />
    </FormDialog>
  );
}

function NewOwner(props: {
  organization: InstanceOrganizationOut;
  onClose(): void;
  onGiven(owner: Owner, link: string | null | undefined): void;
}) {
  const { t } = useI18n();
  const { app } = useClients();
  const confirm = useConfirm();
  const choice = useOwnerChoice();
  const { id, name } = props.organization;
  const give = async (data: FormData) => {
    const owner = ownerOf(choice, data);
    const given = { params: { path: { organization_id: id } }, body: owner };
    const answer = await confirm(() => unwrap(app.POST('/v1/instance/organizations/{organization_id}/owner', given)));
    props.onGiven(owner, answer.link);
  };
  return (
    <FormDialog
      title={t('app.organizations.ownerTitle', { name })}
      submit={t('app.organizations.addOwner')}
      onClose={props.onClose}
      onSubmit={give}
    >
      <OwnerFields choice={choice} />
    </FormDialog>
  );
}

/** Its name, or the domains whose people join it by themselves. */
function ChangeOrganization(props: {
  what: 'rename' | 'domains';
  organization: InstanceOrganizationOut;
  onClose(): void;
  /** `organization`: as it is now; null when nothing was changed. */
  onSaved(organization: InstanceOrganizationOut | null): void;
}) {
  const { t } = useI18n();
  const { app } = useClients();
  const confirm = useConfirm();
  const { what, organization } = props;
  const save = async (data: FormData) => {
    const name = String(data.get('name') ?? '').trim();
    const domains = linesOf(String(data.get('auto_join_domains') ?? ''));
    const same =
      what === 'rename' ? name === organization.name : domains.join('\n') === organization.auto_join_domains.join('\n');
    if (same) return props.onSaved(null);
    const change = {
      params: { path: { organization_id: organization.id } },
      body: what === 'rename' ? { name } : { auto_join_domains: domains },
    };
    props.onSaved(await confirm(() => unwrap(app.PATCH('/v1/instance/organizations/{organization_id}', change))));
  };
  return (
    <FormDialog
      title={t(`app.organizations.${what}Title`, { name: organization.name })}
      submit={t('app.save')}
      onClose={props.onClose}
      onSubmit={save}
    >
      {what === 'rename' ? (
        <Field
          name="name"
          label={t('app.organizations.name')}
          required
          maxLength={200}
          defaultValue={organization.name}
        />
      ) : (
        <TextAreaField
          name="auto_join_domains"
          label={t('app.organizations.domains')}
          hint={t('app.organizations.domainsHint')}
          rows={4}
          defaultValue={organization.auto_join_domains.join('\n')}
        />
      )}
    </FormDialog>
  );
}
