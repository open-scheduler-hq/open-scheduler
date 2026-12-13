/** An organization's start page (`/o/:org`): its workspaces as cards, each linking to its page. */
import type { Workspace } from '@open-scheduler/core';
import { Link, useParams } from 'react-router';
import { unwrap } from '../api/problems';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Loaded, ShowMore } from '../ui/loaded';
import { Page } from '../ui/page';

export const WORKSPACES_PAGE = 100;

export function WorkspacesPage() {
  const { t } = useI18n();
  const { org = '' } = useParams();
  const { library } = useClients();
  const paged = usePaged<Workspace>(
    (cursor, signal) =>
      unwrap(
        library.GET('/v1/workspaces', {
          params: { query: { limit: WORKSPACES_PAGE, ...(cursor ? { cursor } : {}) } },
          signal,
        }),
      ),
    [library, org],
  );
  const items = paged.items ?? [];
  return (
    <Page title={t('app.workspaces.title')}>
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        {items.length === 0 ? (
          <p>{t('app.workspaces.none')}</p>
        ) : (
          <ul className="cards">
            {items.map((workspace) => (
              <li key={workspace.id} className="card">
                <h2>
                  <Link
                    className="card-link"
                    to={`/o/${encodeURIComponent(org)}/w/${encodeURIComponent(workspace.id)}`}
                  >
                    {workspace.name}
                  </Link>
                </h2>
                {workspace.description && <p>{workspace.description}</p>}
              </li>
            ))}
          </ul>
        )}
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
    </Page>
  );
}
