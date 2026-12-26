/**
 * What a page says when the organization's plugins couldn't be read: `PluginsFailed` in a page that is one of them or
 * lists them, `PluginsNotice` over every other one, whose names and settings may come from them.
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/provider';
import { NOT_ON_THE_SHEET } from '../shell/paper';
import { Notice } from '../ui/notice';
import { wideEdges } from '../ui/page';
import { useFailureIsSaid, usePlugins, useSaysFailed } from './load';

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
  ...wideEdges(theme),
  ...NOT_ON_THE_SHEET,
}));

/**
 * Over an organization's pages: some names and settings are missing, until "Try again" has read them. Another page
 * reads them again as well; the notice stays meanwhile.
 */
export function PluginsNotice(props: { organization: string }) {
  const { t } = useI18n();
  const { failed, ready, retry } = usePlugins(props.organization);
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
  if (!shows) return null;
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
