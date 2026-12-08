/**
 * A workspace's settings panel (`…/workspaces/<id>/panels/<panel>`; part H2 plan, decision 12): a `workspace`
 * contribution of an active plugin, mounted with core's `mountSettingsPanel` and the workspace's id, unmounted on
 * leaving; one nobody adds is the not-found page; while the plugins are read, the loading line, and when they fail,
 * a retry.
 */
import { mountSettingsPanel } from '@open-scheduler/core';
import { useEffect, useRef } from 'react';
import { useParams } from 'react-router';
import { useI18n } from '../i18n/provider';
import { NotFound } from '../pages/not-found';
import { keyOrText, usePlugins } from '../plugins/load';
import { useClients } from '../session/session';
import { Page } from '../ui/page';
import { useWorkspaceAdmin } from './workspace-layout';

export function WorkspacePanelPage() {
  const { org = '', panel: id = '' } = useParams();
  const { t, translator, tag } = useI18n();
  const { library } = useClients();
  const { workspace } = useWorkspaceAdmin();
  const { registry, server, ready, failed, retry, panelsFor } = usePlugins(org);
  const panel = panelsFor('workspace').find((item) => item.id === id);
  const box = useRef<HTMLDivElement>(null);
  const workspaceId = workspace.id;

  useEffect(() => {
    const element = box.current;
    if (!ready || !panel || !element) return;
    return mountSettingsPanel(registry, panel, element, { client: library, translator, locale: tag, workspaceId });
  }, [ready, registry, panel, library, translator, tag, workspaceId]);

  if (server && ready && !panel) return <NotFound />;
  if (!server && failed) {
    return (
      <Page title={workspace.name}>
        <div className="notice problem">
          <p role="alert">{t('app.plugins.failed')}</p>
          <button type="button" className="button" onClick={retry}>
            {t('app.retry')}
          </button>
        </div>
      </Page>
    );
  }
  if (!server || !panel || !ready) {
    return (
      <Page title={workspace.name}>
        <p aria-busy="true">{t('app.loading')}</p>
      </Page>
    );
  }
  const title = keyOrText(t, panel.title);
  return (
    <Page title={title} documentTitle={t('app.workspaceAdmin.tab', { section: title, workspace: workspace.name })}>
      <div ref={box} className="settings-panel" />
    </Page>
  );
}
