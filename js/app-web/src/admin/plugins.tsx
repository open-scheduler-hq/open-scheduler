/**
 * The server's plugins in the admin area (`/o/<id>/admin/plugins`; part H1 plan, Task 10, decision 12): a card per
 * plugin with its version, whether it's built in, and what it adds; the tenant settings panels of the UI plugins,
 * each under the server plugin it requires (the others under "Other panels"), each on its own page
 * (`plugins/panels/:panel`), mounted with core's `mountSettingsPanel` without a workspace, as part F's user panels.
 */
import { mountSettingsPanel } from '@open-scheduler/core';
import { useEffect, useId, useRef } from 'react';
import { Link, useParams } from 'react-router';
import { unwrap } from '../api/problems';
import type { PluginOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { NotFound } from '../pages/not-found';
import { keyOrText, usePlugins } from '../plugins/load';
import { useClients } from '../session/session';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';

/** The lists a plugin adds to, in the order the card shows them. */
const ADDITIONS = ['permissions', 'field_types', 'rule_kinds', 'templates', 'channels'] as const;

function PanelLinks(props: { panels: readonly { id: string; title: string }[] }) {
  const { t } = useI18n();
  const { org = '' } = useParams();
  return (
    <ul className="plugin-panels">
      {props.panels.map((panel) => (
        <li key={panel.id}>
          <Link to={`/o/${org}/admin/plugins/panels/${encodeURIComponent(panel.id)}`}>{keyOrText(t, panel.title)}</Link>
        </li>
      ))}
    </ul>
  );
}

function PluginCard(props: { plugin: PluginOut; panels: readonly { id: string; title: string }[] }) {
  const { t } = useI18n();
  const id = useId();
  const { plugin } = props;
  const adds = ADDITIONS.filter((key) => plugin[key].length > 0);
  return (
    <section className="admin-section plugin-card" aria-labelledby={id}>
      <h2 id={id}>{plugin.name}</h2>
      <p>
        {plugin.version && t('app.plugins.version', { version: plugin.version })}
        {plugin.builtin && (
          <>
            {' '}
            <span className="tag">{t('app.plugins.builtin')}</span>
          </>
        )}
      </p>
      {adds.length > 0 || plugin.routes || plugin.ui ? (
        <ul className="plugin-adds">
          {adds.map((key) => (
            <li key={key}>
              {t(`app.plugins.adds.${key}`, { count: plugin[key].length, names: plugin[key].join(', ') })}
            </li>
          ))}
          {plugin.routes && <li>{t('app.plugins.adds.routes')}</li>}
          {plugin.ui && <li>{t('app.plugins.adds.ui')}</li>}
        </ul>
      ) : (
        <p>{t('app.plugins.addsNothing')}</p>
      )}
      {props.panels.length > 0 && (
        <>
          <h3>{t('app.plugins.panels')}</h3>
          <PanelLinks panels={props.panels} />
        </>
      )}
    </section>
  );
}

export function AdminPluginsPage() {
  const { t, language } = useI18n();
  const { library } = useClients();
  const { org = '' } = useParams();
  const list = useApi(
    (signal) => unwrap(library.GET('/v1/plugins', { params: { query: { locale: language } }, signal })),
    [library, language],
  );
  const { panelsFor } = usePlugins(org);
  const tenant = panelsFor('tenant');
  const names = new Set((list.data ?? []).map((plugin) => plugin.name));
  const other = tenant.filter((panel) => !panel.requires || !names.has(panel.requires));

  return (
    <Page title={t('app.admin.plugins')}>
      <p>{t('app.plugins.intro')}</p>
      <Loaded loading={list.loading && !list.data} problem={list.problem} reload={list.reload}>
        {list.data?.length === 0 && <p>{t('app.plugins.none')}</p>}
        {(list.data ?? []).map((plugin) => (
          <PluginCard
            key={plugin.name}
            plugin={plugin}
            panels={tenant.filter((panel) => panel.requires === plugin.name)}
          />
        ))}
        {other.length > 0 && (
          <section className="admin-section" aria-labelledby="other-panels-heading">
            <h2 id="other-panels-heading">{t('app.plugins.otherPanels')}</h2>
            <PanelLinks panels={other} />
          </section>
        )}
      </Loaded>
    </Page>
  );
}

/** A tenant settings panel (`plugins/panels/:panel`): not found unless an active plugin adds it. */
export function TenantPanelPage() {
  const { org = '', panel: id = '' } = useParams();
  const { t, translator, tag } = useI18n();
  const { library } = useClients();
  const { registry, server, ready, failed, retry, panelsFor } = usePlugins(org);
  const panel = panelsFor('tenant').find((item) => item.id === id);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = box.current;
    if (!ready || !panel || !element) return;
    return mountSettingsPanel(registry, panel, element, { client: library, translator, locale: tag });
  }, [ready, registry, panel, library, translator, tag]);

  if (server && ready && !panel) return <NotFound />;
  const back = (
    <p>
      <Link to={`/o/${org}/admin/plugins`}>{t('app.plugins.all')}</Link>
    </p>
  );
  if (!server && failed) {
    return (
      <Page title={t('app.admin.plugins')}>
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
      <Page title={t('app.admin.plugins')}>
        <p aria-busy="true">{t('app.loading')}</p>
      </Page>
    );
  }
  return (
    <Page title={keyOrText(t, panel.title)}>
      {back}
      <div ref={box} className="settings-panel" />
    </Page>
  );
}
