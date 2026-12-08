/**
 * The instance's organizations (`/admin/organizations`; part G plan, decision 12): searched and paged, each with its
 * members, auto-join domains and when it was made; "New organization" makes one with its first owner (a user, or an
 * email whose invitation link shows once); each can be renamed, get auto-join domains (one per line) and get an owner
 * (how an organization whose admins are gone gets one back). Every write goes through the confirmation; one the admin
 * now owns rereads the session (it joins the switcher).
 */
import { useState } from 'react';
import { unwrap } from '../api/problems';
import type { InstanceOrganizationOut } from '../api/types';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useClients, useSession, useSignedIn } from '../session/session';
import { useConfirm } from '../settings/confirm';
import { Dialog } from '../ui/dialog';
import { Field, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded, ShowMore } from '../ui/loaded';
import { Page } from '../ui/page';
import { ShownOnce } from '../ui/shown-once';
import { AdminList, RowActions } from './list';
import { type OwnerChoice, OwnerFields, ownerOf, useOwnerChoice } from './owner-fields';
import { SearchBox } from './search';

export const ORGANIZATIONS_PAGE = 50;

/** The lines of `text`, trimmed, without the empty ones. */
export function linesOf(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

type Editing = { what: 'rename' | 'domains' | 'owner'; organization: InstanceOrganizationOut };

export function InstanceOrganizationsPage() {
  const { t, tag, zone } = useI18n();
  const { app } = useClients();
  const { session } = useSignedIn();
  const { reload } = useSession();
  const confirm = useConfirm();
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
  const choice = useOwnerChoice();
  const dates = new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium' });

  /** After an owner is given: the link to show, and the session reread when the admin is the owner. */
  const owned = async (given: { user_id: string } | { email: string }, link: string | null | undefined) => {
    if ('email' in given && link) setMade({ email: given.email, link });
    if ('user_id' in given && given.user_id === session.user.id) await reload();
  };

  const create = async (data: FormData) => {
    setNote(null);
    setMade(null);
    const owner = ownerOf(choice, data);
    const name = String(data.get('name') ?? '').trim();
    const answer = await confirm(() => unwrap(app.POST('/v1/instance/organizations', { body: { name, owner } })));
    setMaking(false);
    choice.setPerson(null);
    setNote(t('app.organizations.created', { name: answer.name }));
    paged.reload();
    await owned(owner, answer.link);
  };

  return (
    <Page title={t('app.instance.organizations')}>
      <p className="list-note" role="status">
        {note}
      </p>
      {made && (
        <ShownOnce
          label={t('app.organizations.ownerLink', { email: made.email })}
          value={made.link}
          note={t('app.organizations.ownerLinkNote')}
        />
      )}
      {making ? (
        <section className="admin-section">
          <Form
            label={t('app.organizations.new')}
            onSubmit={create}
            submit={t('app.organizations.create')}
            actions={
              <button type="button" className="button" onClick={() => setMaking(false)}>
                {t('app.cancel')}
              </button>
            }
          >
            <Field name="name" label={t('app.organizations.name')} required maxLength={200} autoComplete="off" />
            <OwnerFields choice={choice} />
          </Form>
        </section>
      ) : (
        <div className="admin-toolbar">
          <button
            type="button"
            className="button primary"
            onClick={() => {
              choice.setKind('user');
              choice.setPerson(null);
              setMaking(true);
            }}
          >
            {t('app.organizations.new')}
          </button>
        </div>
      )}
      <SearchBox label={t('app.organizations.search')} onSearch={setQuery} />
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        <AdminList<InstanceOrganizationOut>
          caption={t('app.instance.organizations')}
          empty={query ? t('app.organizations.noneFound') : t('app.organizations.none')}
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
                <button
                  key={what}
                  type="button"
                  className="button"
                  onClick={() => {
                    setNote(null);
                    choice.setKind('user');
                    choice.setPerson(null);
                    setEditing({ what, organization });
                  }}
                >
                  {t(`app.organizations.${what}`)}
                </button>
              ))}
            </RowActions>
          )}
        />
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
      {editing && (
        <OrganizationDialog
          editing={editing}
          choice={choice}
          onClose={() => setEditing(null)}
          onSaved={(organization) => {
            paged.replace(organization);
            setEditing(null);
            setNote(t('app.admin.saved'));
          }}
          onOwner={async (given, link, name) => {
            setEditing(null);
            setMade(null);
            setNote(link ? null : t('app.organizations.ownerAdded', { organization: name }));
            await owned(given, link);
          }}
        />
      )}
    </Page>
  );
}

function OrganizationDialog(props: {
  editing: Editing;
  choice: OwnerChoice;
  onClose(): void;
  onSaved(organization: InstanceOrganizationOut): void;
  onOwner(given: { user_id: string } | { email: string }, link: string | null | undefined, name: string): Promise<void>;
}) {
  const { t } = useI18n();
  const { app } = useClients();
  const confirm = useConfirm();
  const { what, organization } = props.editing;
  const path = { params: { path: { organization_id: organization.id } } };

  const patch = async (body: { name?: string; auto_join_domains?: string[] }) =>
    props.onSaved(
      await confirm(() => unwrap(app.PATCH('/v1/instance/organizations/{organization_id}', { ...path, body }))),
    );

  const cancel = (
    <button type="button" className="button" onClick={props.onClose}>
      {t('app.cancel')}
    </button>
  );

  if (what === 'rename') {
    return (
      <Dialog title={t('app.organizations.renameTitle', { name: organization.name })} onClose={props.onClose}>
        <Form
          onSubmit={(data) => patch({ name: String(data.get('name') ?? '').trim() })}
          submit={t('app.save')}
          actions={cancel}
        >
          <Field
            name="name"
            label={t('app.organizations.name')}
            required
            maxLength={200}
            defaultValue={organization.name}
          />
        </Form>
      </Dialog>
    );
  }
  if (what === 'domains') {
    return (
      <Dialog title={t('app.organizations.domainsTitle', { name: organization.name })} onClose={props.onClose}>
        <Form
          onSubmit={(data) => patch({ auto_join_domains: linesOf(String(data.get('auto_join_domains') ?? '')) })}
          submit={t('app.save')}
          actions={cancel}
        >
          <TextAreaField
            name="auto_join_domains"
            label={t('app.organizations.domains')}
            hint={t('app.organizations.domainsHint')}
            rows={4}
            defaultValue={organization.auto_join_domains.join('\n')}
          />
        </Form>
      </Dialog>
    );
  }
  const give = async (data: FormData) => {
    const owner = ownerOf(props.choice, data);
    const answer = await confirm(() =>
      unwrap(app.POST('/v1/instance/organizations/{organization_id}/owner', { ...path, body: owner })),
    );
    await props.onOwner(owner, answer.link, organization.name);
  };
  return (
    <Dialog title={t('app.organizations.ownerTitle', { name: organization.name })} onClose={props.onClose}>
      <Form onSubmit={give} submit={t('app.organizations.addOwner')} actions={cancel}>
        <OwnerFields choice={props.choice} />
      </Form>
    </Dialog>
  );
}
