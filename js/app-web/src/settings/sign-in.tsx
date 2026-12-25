/**
 * The ways to sign in (`/settings/sign-in`): the providers the account is linked to, each with its email and last
 * use, and "Unlink"; "Link <provider>" for each other provider the installation offers, which goes to it and comes back
 * here. Both go through a confirmation; the server refuses to unlink the last way to sign in, which shows in its words.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { Rows } from '../reads/rows';
import { away } from '../routing/away';
import { useClients, useSession } from '../session/session';
import { Actions } from '../ui/actions';
import { Empty } from '../ui/empty';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { timeAgo } from '../ui/when';
import { useConfirm } from './confirm';
import { SettingText } from './row';

const HERE = '/settings/sign-in';

export function SignInMethodsPage() {
  const { t, translator, tag, zone } = useI18n();
  const { app } = useClients();
  const { status } = useSession();
  const confirm = useConfirm();
  const state = useApi((signal) => unwrap(app.GET('/v1/me/identities', { signal })), [app]);
  const [unlinked, setUnlinked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const items = (state.data?.items ?? []).filter((item) => !unlinked.has(item.id));
  const linked = new Set(items.map((item) => item.provider));
  const others = status.providers.filter((provider) => !linked.has(provider.slug));

  const act = async (action: () => Promise<void>) => {
    setRefusal(null);
    setBusy(true);
    try {
      await action();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    } finally {
      setBusy(false);
    }
  };
  const unlink = (id: string) =>
    act(async () => {
      await confirm(() =>
        unwrap(app.DELETE('/v1/me/identities/{identity_id}', { params: { path: { identity_id: id } } })),
      );
      setUnlinked((before) => new Set([...before, id]));
    });
  const link = (slug: string) =>
    act(async () => {
      const found = await confirm(() =>
        unwrap(app.POST('/v1/me/identities/{slug}', { params: { path: { slug } }, body: { next: HERE } })),
      );
      away.go(found.redirect);
    });

  const links = others.length > 0 && (
    <Actions>
      {others.map((provider) => (
        <Button
          key={provider.slug}
          disabled={busy}
          onClick={() => void link(provider.slug)}
          sx={{ whiteSpace: 'normal' }} // a provider's name may be long
        >
          {t('app.signInMethods.link', { provider: provider.name })}
        </Button>
      ))}
    </Actions>
  );
  return (
    <Page title={t('app.settings.signIn')}>
      {refusal && (
        <Box sx={{ mb: 2 }}>
          <Notice kind="error">{translator.formatProblem(refusal)}</Notice>
        </Box>
      )}
      <Loaded loading={state.loading} problem={state.problem} reload={state.reload}>
        {items.length === 0 ? (
          <Empty title={t('app.signInMethods.none')} action={links} />
        ) : (
          <Box sx={{ display: 'grid', gap: 2 }}>
            <Rows>
              {items.map((item) => (
                <li key={item.id}>
                  <SettingText title={item.name}>
                    {item.email && <span>{item.email}</span>}
                    <span>
                      {item.last_used_at
                        ? t('app.signInMethods.lastUsed', { when: timeAgo(item.last_used_at, tag, zone) })
                        : t('app.signInMethods.neverUsed')}
                    </span>
                  </SettingText>
                  <Button disabled={busy} onClick={() => void unlink(item.id)}>
                    {t('app.signInMethods.unlink')}
                  </Button>
                </li>
              ))}
            </Rows>
            {links}
          </Box>
        )}
      </Loaded>
    </Page>
  );
}
