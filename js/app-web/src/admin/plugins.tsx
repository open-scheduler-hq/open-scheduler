/**
 * The server's plugins in the admin area (`/o/<id>/admin/plugins`): the ways notices go out; a card per plugin with
 * what it is for, its version, whether it's built in, and what it adds; the tenant settings panels of the UI plugins,
 * each under the server plugin it requires (the others under "Other panels"), each on its own page
 * (`plugins/panels/:panel`), mounted with core's `mountSettingsPanel` without a workspace, as part F's user panels.
 */

import Card from '@mui/material/Card';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { mountSettingsPanel } from '@open-scheduler/core';
import { useEffect, useId, useRef } from 'react';
import { Link, useParams } from 'react-router';
import { unwrap } from '../api/problems';
import type { PluginOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { NotFound } from '../pages/not-found';
import { PluginsFailed } from '../plugins/failed';
import { keyOrText, nameOf, pluginText, usePlugins, useSaysFailed } from '../plugins/load';
import { useClients } from '../session/session';
import { BackLink } from '../ui/back-link';
import { Beside } from '../ui/beside';
import { Empty } from '../ui/empty';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { Tag } from '../ui/tag';
import { Named } from './entry';
import { Part } from './part';
import { permissionText } from './permissions';

/** The lists a plugin adds to, in the order the card shows them. */
const ADDITIONS = ['permissions', 'field_types', 'rule_kinds', 'templates', 'channels'] as const;

/** One plugin: what it is, what it adds, its settings. */
const PluginBox = styled(Card)({ display: 'grid', gap: 8, padding: '16px 18px' }) as typeof Card;

/** What it adds, a line each; a long list of names breaks anywhere. */
const Adds = styled('ul')({
  margin: 0,
  paddingInlineStart: 20,
  overflowWrap: 'anywhere',
  '& > li + li': { marginTop: 4 },
});

const Links = styled('ul')({ margin: 0, padding: 0, listStyle: 'none', '& > li + li': { marginTop: 6 } });

function PanelLinks(props: { panels: readonly { id: string; title: string }[] }) {
  const { t } = useI18n();
  const { org = '' } = useParams();
  return (
    <Links>
      {props.panels.map((panel) => (
        <li key={panel.id}>
          <Link to={`/o/${org}/admin/plugins/panels/${encodeURIComponent(panel.id)}`}>
            {nameOf(t, panel.title, 'panel')}
          </Link>
        </li>
      ))}
    </Links>
  );
}

function PluginCard(props: { plugin: PluginOut; panels: readonly { id: string; title: string }[] }) {
  const { t } = useI18n();
  const id = useId();
  const { plugin } = props;
  const { name, about } = pluginText(t, plugin.name);
  const adds = ADDITIONS.filter((key) => plugin[key].length > 0);
  /** Permissions and channels as the other pages call them; the rest are names a template or a rule is written with. */
  const nameIn = (key: (typeof ADDITIONS)[number], item: string) => {
    if (key === 'permissions') return permissionText(t, { name: item, plugin: plugin.name }).label;
    return key === 'channels' ? keyOrText(t, `app.notifications.channel.${item}`, item) : item;
  };
  return (
    <PluginBox component="section" aria-labelledby={id}>
      <Named as="div">
        <Typography variant="h2" id={id}>
          {name}
        </Typography>
        {plugin.builtin && <Tag>{t('app.plugins.builtin')}</Tag>}
        {name !== plugin.name && (
          <Typography component="code" variant="body2" sx={{ color: 'text.secondary' }}>
            {plugin.name}
          </Typography>
        )}
        {plugin.version && (
          <Typography component="span" variant="body2" sx={{ color: 'text.secondary' }}>
            {t('app.plugins.version', { version: plugin.version })}
          </Typography>
        )}
      </Named>
      {about && <Typography>{about}</Typography>}
      {adds.length > 0 || plugin.routes || plugin.ui ? (
        <Adds>
          {adds.map((key) => (
            <li key={key}>
              {t(`app.plugins.adds.${key}`, {
                count: plugin[key].length,
                names: plugin[key].map((item) => nameIn(key, item)).join(' · '),
              })}
            </li>
          ))}
          {plugin.routes && <li>{t('app.plugins.adds.routes')}</li>}
          {plugin.ui && <li>{t('app.plugins.adds.ui')}</li>}
        </Adds>
      ) : (
        !about && <Typography sx={{ color: 'text.secondary' }}>{t('app.plugins.addsNothing')}</Typography>
      )}
      {props.panels.length > 0 && (
        <>
          <Typography variant="h3" sx={{ mt: 1 }}>
            {t('app.plugins.panels')}
          </Typography>
          <PanelLinks panels={props.panels} />
        </>
      )}
    </PluginBox>
  );
}

/** The guide's section on notices, with how a plugin adds a way for them. */
const NOTICES_GUIDE =
  'https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/getting-started.md#20-notifications';

/** The ways notices go out here, as in everyone's notification settings; nothing when they can't be read. */
function NoticeWays() {
  const { t, tag } = useI18n();
  const { app } = useClients();
  const read = useApi((signal) => unwrap(app.GET('/v1/me/notifications', { signal })), [app]);
  if (!read.data) return null;
  const ways = read.data.channels.map((channel) => nameOf(t, `app.notifications.channel.${channel}`, 'channel'));
  return (
    <p>
      {t('app.plugins.ways', { ways: new Intl.ListFormat(tag, { type: 'unit' }).format(ways) })}{' '}
      <a href={NOTICES_GUIDE} target="_blank" rel="noreferrer">
        {t('app.plugins.waysGuide')}
      </a>
    </p>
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
  const { panelsFor, retry } = usePlugins(org);
  // The list can't be read for the reason their names can't: said once, and tried again together.
  useSaysFailed(list.problem !== null);
  const again = () => {
    list.reload();
    retry();
  };
  const tenant = panelsFor('tenant');
  const names = new Set((list.data ?? []).map((plugin) => plugin.name));
  const other = tenant.filter((panel) => !panel.requires || !names.has(panel.requires));

  return (
    <Page title={t('app.admin.plugins')}>
      <p>{t('app.plugins.intro')}</p>
      <NoticeWays />
      <Loaded loading={list.loading && !list.data} problem={list.problem} reload={again}>
        {list.data?.length === 0 && <Empty title={t('app.plugins.none')} />}
        <Beside sx={{ rowGap: 2, mt: 2 }}>
          {(list.data ?? []).map((plugin) => (
            <PluginCard
              key={plugin.name}
              plugin={plugin}
              panels={tenant.filter((panel) => panel.requires === plugin.name)}
            />
          ))}
        </Beside>
        {other.length > 0 && (
          <Part title={t('app.plugins.otherPanels')}>
            <PanelLinks panels={other} />
          </Part>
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
  const back = <BackLink to={`/o/${org}/admin/plugins`}>{t('app.plugins.all')}</BackLink>;
  if (!server && failed) {
    return (
      <Page title={t('app.admin.plugins')}>
        <PluginsFailed onRetry={retry} />
      </Page>
    );
  }
  if (!server || !panel || !ready) {
    return (
      <Page title={t('app.admin.plugins')}>
        <Loaded loading problem={null} reload={retry}>
          {null}
        </Loaded>
      </Page>
    );
  }
  return (
    <Page title={nameOf(t, panel.title, 'panel')}>
      {back}
      <div ref={box} className="settings-panel" />
    </Page>
  );
}
