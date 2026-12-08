/**
 * A workspace's data (`…/workspaces/<id>/data`; part H2 plan, decision 11): H1's three CSV exports for this workspace
 * only, with no choice of workspace: its bookings, its resources, and its quotas' balances on a day (today in its
 * zone by default). The exports read through the person's session, so an admin of the workspace only gets what their
 * reads give. When the server's `csv` plugin is off, the section says so.
 */
import { useParams } from 'react-router';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { Loaded } from '../ui/loaded';
import { BalancesExport, BookingsExport, ResourcesExport } from './data';
import { useWorkspaceAdmin, WorkspaceSection } from './workspace-layout';

export function WorkspaceDataPage() {
  const { t } = useI18n();
  const { org = '' } = useParams();
  const { workspace } = useWorkspaceAdmin();
  const plugins = usePlugins(org);
  const off = plugins.server !== null && !plugins.server.names.has('csv');
  const fixed = { workspaces: [workspace], workspace };

  return (
    <WorkspaceSection label="app.workspaceAdmin.data">
      <p>{t('app.data.workspaceIntro')}</p>
      {plugins.failed && !plugins.server ? (
        <div className="notice problem">
          <p role="alert">{t('app.plugins.failed')}</p>
          <button type="button" className="button" onClick={plugins.retry}>
            {t('app.retry')}
          </button>
        </div>
      ) : off ? (
        <p className="notice">{t('app.data.csvOff')}</p>
      ) : (
        <Loaded loading={!plugins.server} problem={null} reload={plugins.retry}>
          <BookingsExport {...fixed} />
          <ResourcesExport {...fixed} />
          <BalancesExport {...fixed} />
        </Loaded>
      )}
    </WorkspaceSection>
  );
}
