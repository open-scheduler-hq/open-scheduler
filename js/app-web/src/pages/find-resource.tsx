/**
 * `/r/:resource`: a resource's page for whoever has only its id, as from a booking link's "Have an account? Sign in"
 * (M10 spec §6.5), which doesn't say whose it is: looked for in each of the person's organizations.
 */
import { Navigate, useParams } from 'react-router';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSignedIn } from '../session/session';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { NotFound } from './not-found';

export function FindResourcePage() {
  const { t } = useI18n();
  const { resource = '' } = useParams();
  const { session } = useSignedIn();
  const { libraryIn } = useClients();
  const ids = session.organizations.map((organization) => organization.id);
  const found = useApi(
    async (signal) => {
      if (ids.length < 2) return ids[0] ?? null; // its own page says when it isn't there
      const params = { path: { resource_id: resource } };
      const answers = await Promise.all(
        ids.map((id) => libraryIn(id).GET('/v1/resources/{resource_id}', { params, signal })),
      );
      const at = answers.findIndex((answer) => answer.response.ok);
      const broken = answers.find((answer) => answer.response.status >= 500);
      if (at < 0 && broken) await unwrap(Promise.resolve(broken)); // it may be in that one: offer another try
      return ids[at] ?? null;
    },
    [libraryIn, ids.join(' '), resource],
  );
  if (found.data) {
    return <Navigate to={`/o/${encodeURIComponent(found.data)}/r/${encodeURIComponent(resource)}`} replace />;
  }
  if (found.data === null) return <NotFound />;
  return (
    <Page card title={t('app.resource.title')}>
      <Loaded loading={found.loading} problem={found.problem} reload={found.reload}>
        {null}
      </Loaded>
    </Page>
  );
}
