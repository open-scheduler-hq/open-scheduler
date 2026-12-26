/**
 * The groups (`/o/<id>/admin/groups`): each with its description, how many members it has
 * and where its members come from (set here, or a provider); "New group" makes an empty one in a dialog over the list,
 * and its row leads to its page, where members and roles are added.
 */
import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { unwrap } from '../api/problems';
import type { GroupOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { AddButton, useHolds } from '../ui/add-button';
import { Field, TextAreaField } from '../ui/field';
import { useFocusRow } from '../ui/focus-row';
import { FormDialog } from '../ui/form-dialog';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { groupSourceText } from './groups-text';
import { AdminList } from './list';
import { adminNotes, useRereadOnForbidden } from './refusal';
import { StatusLine } from './status-line';

export const GROUP_FIELDS = { 'group.name_taken': 'name' } as const;

export function GroupsPage() {
  const { t } = useI18n();
  const { app } = useClients();
  const { status } = useSession();
  const { org = '' } = useParams();
  const groups = useApi((signal) => unwrap(app.GET('/v1/organization/groups', { signal })), [app]);
  useRereadOnForbidden(groups.problem);
  const [making, setMaking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const focusRow = useFocusRow(groups.data, statusLine);

  const create = async (data: FormData) => {
    const description = String(data.get('description') ?? '').trim();
    const group = await unwrap(
      app.POST('/v1/organization/groups', {
        body: { name: String(data.get('name') ?? '').trim(), ...(description ? { description } : {}) },
      }),
    );
    setNote(t('app.groups.created', { name: group.name }));
    focusRow(group.id);
    groups.reload();
  };

  const holds = useHolds(groups.data?.items);
  const start = (
    <AddButton
      onClick={() => {
        setMaking(true);
        setNote(null);
      }}
    >
      {t('app.groups.new')}
    </AddButton>
  );
  return (
    <Page title={t('app.admin.groups')} actions={holds && start}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Loaded loading={groups.loading} problem={groups.problem} reload={groups.reload} kept={groups.data !== undefined}>
        <AdminList<GroupOut>
          caption={t('app.admin.groups')}
          empty={t('app.groups.none')}
          start={start}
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
      {making && (
        <FormDialog
          title={t('app.groups.new')}
          submit={t('app.groups.create')}
          codeFields={GROUP_FIELDS}
          notes={adminNotes(t)}
          onClose={() => setMaking(false)}
          onSubmit={create}
        >
          <Field name="name" label={t('app.groups.name')} required autoComplete="off" />
          <TextAreaField name="description" label={t('app.groups.description')} rows={2} />
        </FormDialog>
      )}
    </Page>
  );
}
