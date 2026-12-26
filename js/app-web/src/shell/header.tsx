/**
 * The header (M10 spec §2.4, M11 spec §3): the mark and the instance's name, the organization switcher, the product
 * switcher (in an organization's pages, when the person sees more than one product), approvals with their count (for
 * approvers), the bell, the switch between light and dark, and the person's menu. On an account page it names the
 * session's current organization; without one only the switch and the person's menu show, and nothing is polled.
 *
 * It keeps one line at any width: names end in an ellipsis. Under 900 px, beside the switchers, the instance's name and
 * the word "Approvals" give way: where the person is matters more. Under 600 px the organizations and light or dark are
 * in the person's menu, approvals become an icon with the count, as the bell is, and one name stands beside the mark:
 * the product's, else the instance's.
 */
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useTenantAdmin } from '../admin/use-me';
import { problemOf, unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { nameOf } from '../plugins/load';
import { useShell } from '../products/shell-data';
import { useClients, useSession } from '../session/session';
import { ApprovalsLink, readApprovalsCount, useApprovalsChanged } from './approvals-count';
import { Bell, useNoticesRead } from './bell';
import { Mark } from './icons';
import { ModeSwitch } from './mode-switch';
import { useNarrow } from './narrow';
import { OrganizationSwitcher } from './organization-switcher';
import { NOT_ON_THE_SHEET } from './paper';
import { usePoll } from './poll';
import { ProductSwitcher } from './product-switcher';
import { useCurrentProduct } from './sidebar';
import { UserMenu } from './user-menu';

export const POLL_EVERY = 60_000;

/** `organization`: the one the header names (null: none); `products`: whether its product switcher shows. */
export function Header(props: { organization: string | null; products?: boolean }) {
  const { t } = useI18n();
  const { library } = useClients();
  const organization = props.organization;
  const narrow = useNarrow();
  const shell = useShell();
  const [own, setOwn] = useState({ approver: false, workspaceAdmin: false });
  // In an organization's pages the shell read the workspaces; on an account page the header reads them itself.
  const approver = shell ? shell.approver : own.approver;
  const workspaceAdmin = shell ? shell.workspaceAdmin : own.workspaceAdmin;
  const [unread, setUnread] = useState<number | null>(null);
  const [approvals, setApprovals] = useState<string | null>(null);
  const [nudge, setNudge] = useState(0);
  useNoticesRead(() => setNudge((value) => value + 1));
  useApprovalsChanged(() => setNudge((value) => value + 1));
  // Its own read: when it fails, only the link to the administration is missing. A
  // workspace's admins get the link too, from the first page of workspaces below.
  const admin = useTenantAdmin(organization).admin === true || workspaceAdmin;

  useEffect(() => {
    if (!organization || shell) return;
    let current = true;
    unwrap(library.GET('/v1/workspaces', { params: { query: { include: 'actions', limit: 200 } } })).then(
      (page) => {
        if (!current) return;
        const allowed = Object.values(page.actions ?? {});
        setOwn({
          approver: allowed.some((actions) => actions.includes('approve')),
          workspaceAdmin: allowed.some((actions) => actions.includes('admin')),
        });
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [library, organization, shell]);

  usePoll(
    async () => {
      try {
        const [count, waiting] = await Promise.all([
          unwrap(library.GET('/v1/notices/count')),
          approver ? readApprovalsCount(library) : Promise.resolve(null),
        ]);
        setUnread(count.unread);
        setApprovals(waiting);
        return true;
      } catch (error) {
        return !problemOf(error).handled; // the session ended: stop
      }
    },
    { every: POLL_EVERY, enabled: organization !== null, key: `${organization}:${approver}:${nudge}` },
  );

  const current = useCurrentProduct(shell);
  const inProducts = props.products && shell?.named && current !== null;
  const several = inProducts && shell.shown.length > 1;
  // On a phone the product takes the instance's place; until it's known, neither is written.
  const productHere = narrow && props.products && (inProducts || !shell?.settled);
  const switchers = organization !== null && (!narrow || several);
  return (
    <AppBar
      position="sticky"
      elevation={0}
      color="transparent"
      sx={{ bgcolor: 'background.default', borderBottom: 1, borderColor: 'divider', ...NOT_ON_THE_SHEET }}
    >
      <Toolbar disableGutters sx={{ px: { xs: 1, sm: 2 }, gap: { xs: 0.25, sm: 0.5 }, '&&': { minHeight: 56 } }}>
        <Brand named={!productHere} besideOthers={organization !== null} />
        <Box
          {...(switchers ? { component: 'nav', 'aria-label': t('app.shell.navigation') } : {})}
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 0.25,
            minWidth: 0,
            flex: '1 1 0',
            // On a phone a switcher begins as near to the mark as a name alone does, and leaves its name all the room:
            // "Ressourcenplanung" fits 360 px beside approvals, the bell and the person.
            '& > button': { px: { xs: 0.5, sm: 1.25 } },
            '& > button > .MuiButton-endIcon': { ml: { xs: 0.25, sm: 1 } },
          }}
        >
          {organization !== null && !narrow && <OrganizationSwitcher organization={organization} />}
          {several && !narrow && (
            <Box component="span" aria-hidden="true" sx={{ color: 'text.secondary', px: 0.25 }}>
              /
            </Box>
          )}
          {several && <ProductSwitcher shell={shell} current={current} />}
          {inProducts && !several && narrow && (
            <Typography component="span" variant="subtitle1" noWrap sx={{ px: 0.5 }}>
              {nameOf(t, current.product.name, 'product')}
            </Typography>
          )}
        </Box>
        {organization !== null && approver && (
          <ApprovalsLink organization={organization} count={approvals} narrow={narrow} />
        )}
        {organization !== null && <Bell organization={organization} unread={unread} />}
        {!narrow && <ModeSwitch />}
        <UserMenu organization={organization} admin={admin} narrow={narrow} />
      </Toolbar>
    </AppBar>
  );
}

/** The mark, which leads home, with the instance's name; `besideOthers`: as wide as the sidebar below it. */
function Brand(props: { named: boolean; besideOthers: boolean }) {
  const { status } = useSession();
  return (
    <Box
      component={Link}
      to="/"
      aria-label={status.instance_name}
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1.25,
        minWidth: 0,
        minHeight: 'var(--os-app-touch)',
        // Beside the switchers the names share the line; without them this one has it.
        flex: props.named ? '0 1 auto' : 'none',
        width: props.besideOthers ? { md: 216 } : 'auto',
        px: { xs: 0.75, sm: 0 },
        color: 'inherit',
        textDecoration: 'none',
      }}
    >
      <Box component="span" sx={{ display: 'flex', flex: 'none' }}>
        <Mark />
      </Box>
      {props.named && (
        <Typography
          component="span"
          noWrap
          sx={{
            display: props.besideOthers ? { xs: 'block', sm: 'none', md: 'block' } : 'block',
            fontSize: '0.9375rem',
            fontWeight: 650,
            letterSpacing: '-0.015em',
          }}
        >
          {status.instance_name}
        </Typography>
      )}
    </Box>
  );
}
