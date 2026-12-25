/**
 * The instance's sign-in providers (`/admin/sign-in`): each with its redirect URI to give
 * the provider, where it comes from and whether it's on; the environment's are read-only, and a saved one the
 * environment replaces says so. "Add a provider", "Edit" and "Delete" (after asking) go through the confirmation the
 * server may ask for; each change rereads the status, whose providers the sign-in page and the groups show. While a
 * provider's form is open, the other providers can't be edited or deleted.
 */
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { InstanceOrganizationOut, OidcProviderOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { Facts } from '../reads/describe';
import { useClients, useSession } from '../session/session';
import { useConfirm } from '../settings/confirm';
import { Actions } from '../ui/actions';
import { AddButton, useHolds } from '../ui/add-button';
import { ConfirmButton } from '../ui/confirm-button';
import { Empty } from '../ui/empty';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { CopyField } from '../ui/shown-once';
import { Tag } from '../ui/tag';
import { Named } from './entry';
import { RowRefusal, useFocusLater } from './list';
import { everyPage, PAGE } from './names';
import { NewCard } from './new-card';
import { ProviderForm } from './provider-form';
import { refusalText } from './refusal';
import { StatusLine } from './status-line';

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

  const holds = useHolds(providers.data && organizations.data ? items : undefined);
  const start = !editing && (
    <AddButton
      onClick={() => {
        setNote(null);
        setEditing('new');
      }}
    >
      {t('app.providers.add')}
    </AddButton>
  );
  return (
    <Page title={t('app.instance.signIn')} actions={holds && start}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Loaded
        loading={(providers.loading && !providers.data) || (organizations.loading && !organizations.data)}
        problem={providers.problem ?? organizations.problem}
        reload={() => {
          providers.reload();
          organizations.reload();
        }}
      >
        {editing && (
          <NewCard
            title={editing === 'new' ? t('app.providers.newForm') : t('app.providers.editForm', { name: editing.name })}
          >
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
          </NewCard>
        )}
        {items.length === 0 ? (
          start && <Empty title={t('app.providers.none')} action={start} />
        ) : (
          <Providers>
            {items.map((provider) => (
              <ProviderCard key={provider.id} component="article" aria-labelledby={`provider-${provider.id}`}>
                <Named as="div">
                  <Typography variant="h2" id={`provider-${provider.id}`}>
                    {provider.name}
                  </Typography>
                  <Tag tone={provider.enabled ? 'success' : undefined}>
                    {t(provider.enabled ? 'app.providers.on' : 'app.providers.off')}
                  </Tag>
                  {provider.source === 'environment' && <Tag>{t('app.providers.fromEnvironment')}</Tag>}
                  {provider.shadowed && <Tag tone="warning">{t('app.providers.shadowed')}</Tag>}
                </Named>
                <Facts>
                  <dt>{t('app.providers.slug')}</dt>
                  <dd>{provider.slug}</dd>
                  <dt>{t('app.providers.issuer')}</dt>
                  <dd>{provider.issuer}</dd>
                  {provider.organization_id && (
                    <>
                      <dt>{t('app.providers.organization')}</dt>
                      <dd>
                        {known.find((organization) => organization.id === provider.organization_id)?.name ??
                          provider.organization_id}
                      </dd>
                    </>
                  )}
                </Facts>
                <div>
                  <CopyField label={t('app.providers.redirectUri')} value={provider.redirect_uri} />
                </div>
                {provider.source !== 'environment' && (
                  <Actions>
                    <Button
                      disabled={editing !== null}
                      onClick={() => {
                        setNote(null);
                        setEditing(provider);
                      }}
                    >
                      {t('app.providers.edit')}
                    </Button>
                    <ConfirmButton
                      label={t('app.providers.delete')}
                      disabled={editing !== null}
                      confirm={t('app.providers.deleteConfirm', { name: provider.name })}
                      onConfirm={() => void remove(provider)}
                    />
                  </Actions>
                )}
                {refusal?.id === provider.id && <RowRefusal>{refusalText(translator, refusal.problem)}</RowRefusal>}
              </ProviderCard>
            ))}
          </Providers>
        )}
      </Loaded>
    </Page>
  );
}

const Providers = styled('div')({ display: 'grid', gap: 16 });

const ProviderCard = styled(Card)({ display: 'grid', gap: 14, padding: '16px 18px' }) as typeof Card;
