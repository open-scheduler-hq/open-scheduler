/**
 * The sessions (`/settings/sessions`): every signed-in browser of the account, with its device, address and last use,
 * and which is this one; "Sign out" ends another, "Sign out everywhere else" all the others, each after asking.
 */
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import type { Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { Rows } from '../reads/rows';
import { useClients } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { timeAgo } from '../ui/when';
import { SettingText } from './row';

const BROWSERS: readonly [RegExp, string][] = [
  [/\bEdg(e|A|iOS)?\//, 'Edge'],
  [/\b(OPR|Opera)\//, 'Opera'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  [/\b(Chrome|CriOS|Chromium)\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
];
const SYSTEMS: readonly [RegExp, string][] = [
  [/\b(iPhone|iPad|iPod)\b/, 'iOS'],
  [/\bAndroid\b/, 'Android'],
  [/\bWindows\b/, 'Windows'],
  [/\b(Macintosh|Mac OS X)\b/, 'macOS'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bLinux\b/, 'Linux'],
];

/** "Chrome on macOS" from a user agent; its first 60 characters when neither is known; null for none. */
export function deviceOf(userAgent: string): { browser: string; system: string } | string | null {
  const agent = userAgent.trim();
  if (!agent) return null;
  const browser = BROWSERS.find(([pattern]) => pattern.test(agent))?.[1];
  const system = SYSTEMS.find(([pattern]) => pattern.test(agent))?.[1];
  if (browser && system) return { browser, system };
  return browser ?? system ?? (agent.length > 60 ? `${agent.slice(0, 59)}…` : agent);
}

export function SessionsPage() {
  const { t, translator, tag, zone } = useI18n();
  const { app } = useClients();
  const state = useApi((signal) => unwrap(app.GET('/v1/me/sessions', { signal })), [app]);
  const [ended, setEnded] = useState<ReadonlySet<string> | 'others'>(new Set());
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const items = (state.data?.items ?? []).filter((item) => (ended === 'others' ? item.current : !ended.has(item.id)));

  const act = async (action: () => Promise<unknown>, done: () => void) => {
    setRefusal(null);
    try {
      await action();
      done();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    }
  };
  const endOne = (id: string) =>
    act(
      () => unwrap(app.DELETE('/v1/me/sessions/{session_id}', { params: { path: { session_id: id } } })),
      () => setEnded((before) => (before === 'others' ? before : new Set([...before, id]))),
    );
  const endOthers = () =>
    act(
      () => unwrap(app.DELETE('/v1/me/sessions')),
      () => setEnded('others'),
    );
  const device = (agent: string) => {
    const found = deviceOf(agent);
    if (found === null) return t('app.sessions.unknownDevice');
    return typeof found === 'string' ? found : t('app.sessions.device', found);
  };

  return (
    <Page title={t('app.settings.sessions')} subtitle={t('app.sessions.intro')}>
      {refusal && (
        <Box sx={{ mb: 2 }}>
          <Notice kind="error">{translator.formatProblem(refusal)}</Notice>
        </Box>
      )}
      <Loaded loading={state.loading} problem={state.problem} reload={state.reload}>
        <Rows>
          {items.map((item) => (
            <li key={item.id} aria-label={device(item.user_agent)}>
              <SettingText
                title={device(item.user_agent)}
                chip={
                  item.current && (
                    <Chip size="small" variant="outlined" color="success" label={t('app.sessions.current')} />
                  )
                }
              >
                {item.address && <span>{item.address}</span>}
                <span>{t('app.sessions.lastSeen', { when: timeAgo(item.last_seen_at, tag, zone) })}</span>
              </SettingText>
              {!item.current && (
                <ConfirmButton
                  label={t('app.sessions.end')}
                  confirm={t('app.sessions.endConfirm')}
                  onConfirm={() => void endOne(item.id)}
                />
              )}
            </li>
          ))}
        </Rows>
        {items.some((item) => !item.current) && (
          <Box sx={{ mt: 2 }}>
            <ConfirmButton
              label={t('app.sessions.endOthers')}
              confirm={t('app.sessions.endOthersConfirm')}
              onConfirm={() => void endOthers()}
            />
          </Box>
        )}
      </Loaded>
    </Page>
  );
}
