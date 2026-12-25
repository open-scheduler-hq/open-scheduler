/** The organization's other workspaces (`/o/:org/workspaces`, and `/o/:org` without products) as cards, each linking to its page. */

import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Workspace } from '@open-scheduler/core';
import { Link, useParams } from 'react-router';
import { unwrap } from '../api/problems';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useShell } from '../products/shell-data';
import { useClients } from '../session/session';
import { Empty } from '../ui/empty';
import { Loaded, ShowMore } from '../ui/loaded';
import { Page } from '../ui/page';

export const WORKSPACES_PAGE = 100;

const Cards = styled('ul')({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(min(16rem, 100%), 1fr))',
  gap: 16,
  margin: 0,
  padding: 0,
  listStyle: 'none',
});

/** A workspace's card is its link: anywhere on it opens the workspace, and only its name is read out as the link. */
const WorkspaceCard = styled('li')(({ theme }) => {
  const { palette } = theme.vars ?? theme;
  return {
    position: 'relative',
    padding: 16,
    border: `1px solid ${palette.divider}`,
    borderRadius: 10,
    backgroundColor: palette.background.paper,
    '&:hover': { borderColor: palette.control.quiet, backgroundColor: palette.background.hover },
    '& a::after': { content: '""', position: 'absolute', inset: 0, borderRadius: 10 },
    '& a:focus-visible': { outline: 'none' },
    '& a:focus-visible::after': { outline: `2px solid ${palette.primary.main}`, outlineOffset: 2 },
  };
});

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
  // A product's workspace is the product's pages' (M10 spec §2.4): this list holds the others.
  const items = (paged.items ?? []).filter((workspace) => !workspace.product);
  const shell = useShell();
  const products = shell?.products.some((product) => product.added) === true;
  // Where nothing is set up yet, whoever runs the organization is the one to do it.
  const start = !products && shell?.tenantAdmin === true && shell.products.length > 0;
  return (
    <Page title={products ? t('app.workspaces.others') : t('app.workspaces.title')}>
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        {items.length === 0 && start ? (
          <Empty
            title={t('app.workspaces.noProducts')}
            text={t('app.workspaces.noProductsText')}
            action={
              <Button
                component={Link}
                to={`/o/${encodeURIComponent(org)}/admin/products`}
                variant="contained"
                color="primary"
              >
                {t('app.workspaces.chooseProduct')}
              </Button>
            }
          />
        ) : items.length === 0 ? (
          <Empty title={t('app.workspaces.none')} />
        ) : (
          <Cards>
            {items.map((workspace) => (
              <WorkspaceCard key={workspace.id}>
                <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                  <MuiLink
                    component={Link}
                    to={`/o/${encodeURIComponent(org)}/w/${encodeURIComponent(workspace.id)}`}
                    underline="none"
                    sx={{ color: 'inherit' }}
                  >
                    {workspace.name}
                  </MuiLink>
                </Typography>
                {workspace.description && (
                  <Typography sx={{ mt: 0.25, color: 'text.secondary' }}>{workspace.description}</Typography>
                )}
              </WorkspaceCard>
            ))}
          </Cards>
        )}
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
    </Page>
  );
}
