/**
 * A plugin's settings panel (`/o/<id>/settings/panels/<panel>`, part F plan, decision 12): the user panel of a plugin
 * active in the organization, mounted with `mountSettingsPanel` once the plugins' texts are the translator's, and
 * unmounted on leaving. A panel the organization's plugins don't have is not found.
 */
import { mountSettingsPanel } from '@open-scheduler/core';
import { useEffect, useRef } from 'react';
import { useParams } from 'react-router';
import { useI18n } from '../i18n/provider';
import { NotFound } from '../pages/not-found';
import { keyOrText, usePlugins } from '../plugins/load';
import { useClients } from '../session/session';
import { Page } from '../ui/page';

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
      <Page title={t('app.settings.title')}>
        <p aria-busy="true">{t('app.loading')}</p>
      </Page>
    );
  }
  return (
    <Page title={keyOrText(t, panel.title)}>
      <div ref={box} className="settings-panel" />
    </Page>
  );
}
