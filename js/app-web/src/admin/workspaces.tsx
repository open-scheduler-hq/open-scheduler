/**
 * The workspaces in the admin area (`/o/<id>/admin/advanced/workspaces`): those the admin may
 * view (the library's rule, so an empty list says whose show), each with its time zone and description, linked to its
 * own area (`workspace-layout.tsx`, part H2). "New workspace" is for the organization's admins.
 */
import { useEffect, useRef } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import type { WorkspaceOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { productName, useShell } from '../products/shell-data';
import { useClients } from '../session/session';
import { AddButton, useHolds } from '../ui/add-button';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { Tag } from '../ui/tag';
import { readCatalog } from './catalog';
import type { DeletedState } from './delete-workspace';
import { Named } from './entry';
import { useAdminAccess } from './layout';
import { AdminList, CutNotice } from './list';
import { useRereadOnForbidden } from './refusal';
import { StatusLine } from './status-line';

/** A file name for `name`: characters a file name can't hold become `-`. */
export function fileName(name: string, extension: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters can't be in a file name either.
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim();
  return `${safe || 'workspace'}.${extension}`;
}

export function AdminWorkspacesPage() {
  const shell = useShell();
  const { t } = useI18n();
  const { library } = useClients();
  const { org = '' } = useParams();
  const location = useLocation();
  const { scope } = useAdminAccess();
  const catalog = useApi((signal) => readCatalog(library, signal, { workspaces: true }), [library]);
  useRereadOnForbidden(catalog.problem);
  const deleted = (location.state as Partial<DeletedState> | null)?.deleted;
  const statusLine = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (deleted) statusLine.current?.focus();
  }, [deleted]);

  const holds = useHolds(catalog.data?.workspaces);
  const start = scope.tenant ? (
    <AddButton to={`/o/${org}/admin/advanced/workspaces/new`}>{t('app.adminWorkspaces.new')}</AddButton>
  ) : undefined;
  return (
    <Page title={t('app.admin.workspaces')} actions={holds && start}>
      <StatusLine ref={statusLine}>{deleted ? t('app.adminWorkspaces.deleted', { name: deleted }) : null}</StatusLine>
      <CutNotice cut={catalog.data?.cut} problem={catalog.problem} />
      <Loaded loading={catalog.loading && !catalog.data} problem={catalog.problem} reload={catalog.reload}>
        <AdminList<WorkspaceOut>
          caption={t('app.admin.workspaces')}
          empty={t('app.adminWorkspaces.none')}
          start={start}
          rows={catalog.data?.workspaces ?? []}
          rowKey={(workspace) => workspace.id}
          columns={[
            {
              key: 'name',
              label: t('app.adminWorkspaces.name'),
              cell: (workspace) => {
                const product = productName(t, shell, workspace);
                return (
                  <Named>
                    <Link to={`/o/${org}/admin/advanced/workspaces/${workspace.id}`}>{workspace.name}</Link>
                    {product && <Tag>{product}</Tag>}
                  </Named>
                );
              },
            },
            { key: 'zone', label: t('app.adminWorkspaces.timeZone'), cell: (workspace) => workspace.time_zone },
            {
              key: 'description',
              label: t('app.adminWorkspaces.description'),
              cell: (workspace) => workspace.description ?? '',
            },
          ]}
        />
      </Loaded>
    </Page>
  );
}
