/**
 * A plugin's settings panel (`/o/<id>/settings/panels/<panel>`): the user panel of a plugin
 * active in the organization, mounted with `mountSettingsPanel` once the plugins' texts are the translator's, and
 * unmounted on leaving. A panel the organization's plugins don't have is not found. The calendar feeds' says what they
 * are for, and leads to where they are made.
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
import { FEEDS_PANEL, FeedPlaces } from './feeds';

export function PanelPage() {
  const { org = '', panel: id = '' } = useParams();
  const { t, translator, tag } = useI18n();
  const { library } = useClients();
  const { registry, server, ready, failed, retry, panels } = usePlugins(org);
  const panel = panels.find((item) => item.id === id);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = box.current;
    if (!ready || !panel || !element) return;
    return mountSettingsPanel(registry, panel, element, { client: library, translator, locale: tag });
  }, [ready, registry, panel, library, translator, tag]);

  if (server && !panel) return <NotFound />;
  if (!server && failed) {
    return (
      <Page title={t('app.settings.title')}>
        <PluginsFailed onRetry={retry} />
      </Page>
    );
  }
  if (!server || !panel || !ready) {
    return (
      <Page title={t('app.settings.title')}>
        <Loaded loading problem={null} reload={retry}>
          {null}
        </Loaded>
      </Page>
    );
  }
  const feeds = panel.id === FEEDS_PANEL;
  return (
    <Page title={nameOf(t, panel.title, 'panel')} subtitle={feeds && t('app.settings.feeds.text')}>
      <div ref={box} className="settings-panel" />
      {feeds && <FeedPlaces />}
    </Page>
  );
}
