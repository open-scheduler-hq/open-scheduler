/**
 * A workspace's settings panel (`…/workspaces/<id>/panels/<panel>`): a `workspace`
 * contribution of an active plugin, mounted with core's `mountSettingsPanel` and the workspace's id, unmounted on
 * leaving; one nobody adds is the not-found page; while the plugins are read, the loading line, and when they fail,
 * a retry.
 */
import { mountSettingsPanel } from '@open-scheduler/core';
import { useEffect, useRef } from 'react';
import { useParams } from 'react-router';
import { useI18n } from '../i18n/provider';
import { NotFound } from '../pages/not-found';
import { PluginsFailed } from '../plugins/failed';
import { nameOf, usePlugins } from '../plugins/load';
import { useClients } from '../session/session';
import { Loaded } from '../ui/loaded';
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
  const lost = !server && failed;
  const there = server && panel && ready;
  const title = there ? nameOf(t, panel.title, 'panel') : t('app.unnamed.panel');
  // One page while it loads and once it is there: the focus stays where the reader took it meanwhile. Another one after
  // "Try again", which goes: the heading has the focus then.
  return (
    <Page
      key={lost ? 'lost' : 'panel'}
      title={title}
      documentTitle={t('app.workspaceAdmin.tab', { section: title, workspace: workspace.name })}
    >
      {lost && <PluginsFailed onRetry={retry} />}
      {!lost && !there && (
        <Loaded loading problem={null} reload={retry}>
          {null}
        </Loaded>
      )}
      {there && <div ref={box} className="settings-panel" />}
    </Page>
  );
}
