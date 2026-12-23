/**
 * The instance's sign-in providers (`/admin/sign-in`): each with its redirect URI to give
 * the provider, where it comes from and whether it's on; the environment's are read-only, and a saved one the
 * environment replaces says so. "Add a provider", "Edit" and "Delete" (after asking) go through the confirmation the
 * server may ask for; each change rereads the status, whose providers the sign-in page and the groups show. While a
 * provider's form is open, the other providers can't be edited or deleted.
 */
import type { Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { InstanceOrganizationOut, OidcProviderOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { useConfirm } from '../settings/confirm';
import { ConfirmButton } from '../ui/confirm-button';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { CopyField } from '../ui/shown-once';
import { useFocusLater } from './list';
import { everyPage, PAGE } from './names';
import { ProviderForm } from './provider-form';
import { refusalText } from './refusal';

export function InstanceProvidersPage() {
  const { t, translator } = useI18n();
  const { app } = useClients();
  const { reload } = useSession();
  const confirm = useConfirm();
  const providers = useApi((signal) => unwrap(app.GET('/v1/instance/oidc-providers', { signal })), [app]);
  const organizations = useApi(
    (signal) =>
      everyPage<InstanceOrganizationOut>((cursor) =>
        unwrap(
          app.GET('/v1/instance/organizations', {
            params: { query: { limit: PAGE, ...(cursor ? { cursor } : {}) } },
            signal,
          }),
        ),
      ),
    [app],
  );
  const [editing, setEditing] = useState<OidcProviderOut | 'new' | null>(null);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const known = organizations.data?.items ?? [];
  const items = (providers.data?.items ?? []).filter((provider) => !removed.has(provider.id));

  const remove = async (provider: OidcProviderOut) => {
    setNote(null);
    setRefusal(null);
    try {
      await confirm(() =>
        unwrap(
          app.DELETE('/v1/instance/oidc-providers/{provider_id}', { params: { path: { provider_id: provider.id } } }),
        ),
      );
      setRemoved((before) => new Set([...before, provider.id]));
      setNote(t('app.providers.deleted', { name: provider.name }));
      later(() => statusLine.current?.focus());
      await reload();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal({ id: provider.id, problem: found.problem });
    }
  };

  return (
    <Page title={t('app.instance.signIn')}>
      <p className="list-note" role="status" tabIndex={-1} ref={statusLine}>
        {note}
      </p>
      <Loaded
        loading={(providers.loading && !providers.data) || (organizations.loading && !organizations.data)}
        problem={providers.problem ?? organizations.problem}
        reload={() => {
          providers.reload();
          organizations.reload();
        }}
      >
        {editing ? (
          <section className="admin-section" aria-labelledby="provider-form-title">
            <h2 id="provider-form-title">
              {editing === 'new' ? t('app.providers.newForm') : t('app.providers.editForm', { name: editing.name })}
            </h2>
            <ProviderForm
              // One form per provider: its fields' values are the provider's, never another's.
              key={editing === 'new' ? 'new' : editing.id}
              provider={editing === 'new' ? undefined : editing}
              organizations={known}
              onCancel={() => setEditing(null)}
              onSaved={(provider) => {
                setEditing(null);
                setNote(t(editing === 'new' ? 'app.providers.added' : 'app.admin.saved', { name: provider.name }));
                providers.reload();
                void reload();
              }}
            />
          </section>
        ) : (
          <div className="admin-toolbar">
            <button
              type="button"
              className="button primary"
              onClick={() => {
                setNote(null);
                setEditing('new');
              }}
            >
              {t('app.providers.add')}
            </button>
          </div>
        )}
        {items.length === 0 && <p>{t('app.providers.none')}</p>}
        <div className="provider-cards">
          {items.map((provider) => (
            <article key={provider.id} className="provider-card" aria-labelledby={`provider-${provider.id}`}>
              <h2 id={`provider-${provider.id}`}>{provider.name}</h2>
              <p>
                <span className="tag">{t(provider.enabled ? 'app.providers.on' : 'app.providers.off')}</span>
                {provider.source === 'environment' && <span className="tag">{t('app.providers.fromEnvironment')}</span>}
                {provider.shadowed && <span className="tag">{t('app.providers.shadowed')}</span>}
              </p>
              <dl className="facts">
                <div>
                  <dt>{t('app.providers.slug')}</dt>
                  <dd>{provider.slug}</dd>
                </div>
                <div>
                  <dt>{t('app.providers.issuer')}</dt>
                  <dd>{provider.issuer}</dd>
                </div>
                {provider.organization_id && (
                  <div>
                    <dt>{t('app.providers.organization')}</dt>
                    <dd>
                      {known.find((organization) => organization.id === provider.organization_id)?.name ??
                        provider.organization_id}
                    </dd>
                  </div>
                )}
              </dl>
              <CopyField label={t('app.providers.redirectUri')} value={provider.redirect_uri} />
              {provider.source !== 'environment' && (
                <div className="admin-toolbar">
                  <button
                    type="button"
                    className="button"
                    disabled={editing !== null}
                    onClick={() => {
                      setNote(null);
                      setEditing(provider);
                    }}
                  >
                    {t('app.providers.edit')}
                  </button>
                  <ConfirmButton
                    label={t('app.providers.delete')}
                    disabled={editing !== null}
                    confirm={t('app.providers.deleteConfirm', { name: provider.name })}
                    onConfirm={() => void remove(provider)}
                  />
                </div>
              )}
              {refusal?.id === provider.id && (
                <p className="field-error" role="alert">
                  {refusalText(translator, refusal.problem)}
                </p>
              )}
            </article>
          ))}
        </div>
      </Loaded>
    </Page>
  );
}
