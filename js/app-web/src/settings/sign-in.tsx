/**
 * The ways to sign in (`/settings/sign-in`): the providers the account is linked to, each with its email and last
 * use, and "Unlink"; "Link <provider>" for each other provider the installation offers, which goes to it and comes back
 * here. Both go through a confirmation; the server refuses to unlink the last way to sign in, which shows in its words.
 */
import type { Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { away } from '../routing/away';
import { useClients, useSession } from '../session/session';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { timeAgo } from '../ui/when';
import { useConfirm } from './confirm';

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

  return (
    <Page title={t('app.settings.signIn')}>
      {refusal && (
        <p className="notice problem" role="alert">
          {translator.formatProblem(refusal)}
        </p>
      )}
      <Loaded loading={state.loading} problem={state.problem} reload={state.reload}>
        {items.length === 0 ? (
          <p>{t('app.signInMethods.none')}</p>
        ) : (
          <ul className="settings-list">
            {items.map((item) => (
              <li key={item.id} className="settings-row">
                <div className="settings-row-main">
                  <strong>{item.name}</strong>
                  <p className="settings-meta">
                    {item.email && <span>{item.email}</span>}
                    <span>
                      {item.last_used_at
                        ? t('app.signInMethods.lastUsed', { when: timeAgo(item.last_used_at, tag, zone) })
                        : t('app.signInMethods.neverUsed')}
                    </span>
                  </p>
                </div>
                <button type="button" className="button" disabled={busy} onClick={() => void unlink(item.id)}>
                  {t('app.signInMethods.unlink')}
                </button>
              </li>
            ))}
          </ul>
        )}
        {others.length > 0 && (
          <div className="settings-actions">
            {others.map((provider) => (
              <button
                key={provider.slug}
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void link(provider.slug)}
              >
                {t('app.signInMethods.link', { provider: provider.name })}
              </button>
            ))}
          </div>
        )}
      </Loaded>
    </Page>
  );
}
