/**
 * The groups (`/o/<id>/admin/groups`; part G plan, decision 8): each with its description, how many members it has
 * and where its members come from (set here, or a provider); "New group" makes an empty one and opens it.
 */
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { unwrap } from '../api/problems';
import type { GroupOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { Field, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { groupSourceText } from './groups-text';
import { AdminList } from './list';
import { adminNotes, useRereadOnForbidden } from './refusal';

export const GROUP_FIELDS = { 'group.name_taken': 'name' } as const;

export function GroupsPage() {
  const { t } = useI18n();
  const { app } = useClients();
  const { status } = useSession();
  const { org = '' } = useParams();
  const navigate = useNavigate();
  const groups = useApi((signal) => unwrap(app.GET('/v1/organization/groups', { signal })), [app]);
  useRereadOnForbidden(groups.problem);
  const [making, setMaking] = useState(false);

  const create = async (data: FormData) => {
    const description = String(data.get('description') ?? '').trim();
    const group = await unwrap(
      app.POST('/v1/organization/groups', {
        body: { name: String(data.get('name') ?? '').trim(), ...(description ? { description } : {}) },
      }),
    );
    navigate(`/o/${org}/admin/groups/${group.id}`);
  };

  return (
    <Page title={t('app.admin.groups')}>
      {making ? (
        <section className="admin-section" aria-labelledby="new-group-heading">
          <h2 id="new-group-heading">{t('app.groups.new')}</h2>
          <Form
            onSubmit={create}
            submit={t('app.groups.create')}
            codeFields={GROUP_FIELDS}
            notes={adminNotes(t)}
            actions={
              <button type="button" className="button" onClick={() => setMaking(false)}>
                {t('app.cancel')}
              </button>
            }
          >
            <Field name="name" label={t('app.groups.name')} required autoComplete="off" />
            <TextAreaField name="description" label={t('app.groups.description')} rows={2} />
          </Form>
        </section>
      ) : (
        <div className="admin-toolbar">
          <button type="button" className="button primary" onClick={() => setMaking(true)}>
            {t('app.groups.new')}
          </button>
        </div>
      )}
      <Loaded loading={groups.loading && !groups.data} problem={groups.problem} reload={groups.reload}>
        <AdminList<GroupOut>
          caption={t('app.admin.groups')}
          empty={t('app.groups.none')}
          rows={groups.data?.items ?? []}
          rowKey={(group) => group.id}
          columns={[
            {
              key: 'name',
              label: t('app.groups.name'),
              cell: (group) => <Link to={`/o/${org}/admin/groups/${group.id}`}>{group.name}</Link>,
            },
            { key: 'description', label: t('app.groups.description'), cell: (group) => group.description },
            {
              key: 'members',
              label: t('app.groups.members'),
              cell: (group) => t('app.groups.count', { count: group.member_ids.length }),
            },
            { key: 'source', label: t('app.groups.source'), cell: (group) => groupSourceText(t, group, status) },
          ]}
        />
      </Loaded>
    </Page>
  );
}
