/**
 * What a page says when the organization's plugins couldn't be read: `PluginsFailed` in a page that is one of them or
 * lists them, `PluginsNotice` over every other one, whose names and settings may come from them. `PluginsNotice` also
 * says when a plugin's own script couldn't be loaded, to the organization's admins: nobody else can do anything about it.
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/provider';
import { useShell } from '../products/shell-data';
import { NOT_ON_THE_SHEET } from '../shell/paper';
import { Notice } from '../ui/notice';
import { pageEdges } from '../ui/page';
import { type Plugins, pluginText, useFailureIsSaid, usePlugins, useSaysFailed } from './load';

/**
 * The organization's plugins couldn't be read, so neither can the page that is one of them: "Try again". `text`: what
 * is said instead where it isn't about their settings.
 */
export function PluginsFailed(props: { text?: string; onRetry(): void }) {
  const { t } = useI18n();
  useSaysFailed();
  return (
    <Notice
      kind="error"
      action={
        <Button size="small" variant="text" onClick={props.onRetry}>
          {t('app.retry')}
        </Button>
      }
    >
      {props.text ?? t('app.plugins.failed')}
    </Notice>
  );
}

/** Between the page's own edges; the space at the page's top separates the two. */
const Place = styled('div')(({ theme }) => ({
  padding: '16px 16px 0',
  [theme.breakpoints.down('sm')]: { padding: '12px 12px 0' },
  ...pageEdges(theme),
  ...NOT_ON_THE_SHEET,
}));

/**
 * Over an organization's pages: some names and settings are missing, until "Try again" has read them. Another page
 * reads them again as well; the notice stays meanwhile.
 */
export function PluginsNotice(props: { organization: string }) {
  const { t } = useI18n();
  const plugins = usePlugins(props.organization);
  const { failed, ready, retry } = plugins;
  const said = useFailureIsSaid();
  const [shown, setShown] = useState(false);
  const [pressed, setPressed] = useState(false);
  const shows = !said && (failed || (shown && !ready));
  if (shows !== shown) setShown(shows);
  useEffect(() => {
    if (!pressed || !ready) return;
    setPressed(false);
    // The button the focus was on is gone.
    if (document.activeElement === document.body) document.querySelector<HTMLElement>('main h1')?.focus();
  }, [pressed, ready]);
  if (!shows) return <WithoutUi plugins={plugins} />;
  return (
    <Place>
      <Notice
        kind="warning"
        role="status"
        action={
          <Button
            size="small"
            variant="text"
            loading={!failed}
            onClick={() => {
              setPressed(true);
              retry();
            }}
          >
            {t('app.retry')}
          </Button>
        }
      >
        {t('app.plugins.textsFailed')}
      </Notice>
    </Place>
  );
}

/**
 * The plugins whose script couldn't be loaded: what it adds to the pages is missing, and nothing there says so. In one
 * line, which an admin can close until the app is opened anew or another plugin joins them. `plugins`: as the notice
 * above read them, since each part that reads them itself tries a failed read again as it comes.
 */
function WithoutUi(props: { plugins: Plugins }) {
  const { t, tag } = useI18n();
  const { withoutUi, retryUi, ready } = props.plugins;
  const admin = useShell()?.tenantAdmin === true;
  const [closed, setClosed] = useState<readonly string[]>([]);
  const [trying, setTrying] = useState(false);
  const [pressed, setPressed] = useState(false);
  // Their names are among their texts.
  const shows = admin && ready && withoutUi.some((name) => !closed.includes(name));
  useEffect(() => {
    if (!pressed || shows) return;
    setPressed(false);
    if (document.activeElement === document.body) document.querySelector<HTMLElement>('main h1')?.focus();
  }, [pressed, shows]);
  if (!shows) return null;
  const names = withoutUi.map((name) => pluginText(t, name).name);
  const retry = async () => {
    setPressed(true);
    setTrying(true);
    await retryUi();
    setTrying(false);
  };
  const close = () => {
    setPressed(true);
    setClosed(withoutUi);
  };
  return (
    <Place>
      <Notice
        kind="warning"
        role="status"
        action={
          <>
            <Button size="small" variant="text" loading={trying} onClick={() => void retry()}>
              {t('app.retry')}
            </Button>
            <Button size="small" variant="text" onClick={close}>
              {t('app.close')}
            </Button>
          </>
        }
      >
        {t('app.plugins.uiFailed', {
          count: names.length,
          names: new Intl.ListFormat(tag, { type: 'conjunction' }).format(names),
        })}
      </Notice>
    </Place>
  );
}
