/**
 * The header (M10 spec §2.4): the instance's name, the organization switcher, the product switcher (in an
 * organization's pages, when the person sees more than one product), approvals with their count (for approvers,
 * beside the bell), the bell and the person's menu. On an account page it names the session's current organization;
 * without one only the person's menu shows, and nothing is polled. Under 600 px all but the name, approvals and the
 * bell fold behind "Menu", and the header keeps one line: approvals become an icon with the count, as the bell is,
 * and the instance's name ends in an ellipsis (styles/old/shell.css).
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useTenantAdmin } from '../admin/use-me';
import { problemOf, unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useShell } from '../products/shell-data';
import { useOnNavigation } from '../routing/on-navigation';
import { useClients, useSession } from '../session/session';
import { ApprovalsLink, readApprovalsCount, useApprovalsChanged } from './approvals-count';
import { Bell, useNoticesRead } from './bell';
import { useNarrow } from './narrow';
import { OrganizationSwitcher } from './organization-switcher';
import { usePoll } from './poll';
import { ProductSwitcher } from './product-switcher';
import { UserMenu } from './user-menu';

export const POLL_EVERY = 60_000;

/** `organization`: the one the header names (null: none); `products`: whether its product switcher shows. */
export function Header(props: { organization: string | null; products?: boolean }) {
  const { t } = useI18n();
  const { status } = useSession();
  const { library } = useClients();
  const organization = props.organization;
  const narrow = useNarrow();
  const [open, setOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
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

  useOnNavigation(() => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      menuButton.current?.focus();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [open]);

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

  return (
    <header className="app-header">
      <Link to="/" className="brand">
        {status.instance_name}
      </Link>
      {narrow && (
        <button
          ref={menuButton}
          type="button"
          className="menu-button"
          aria-expanded={open}
          aria-controls="app-menu"
          onClick={() => setOpen((value) => !value)}
        >
          {t('app.shell.menu')}
        </button>
      )}
      <nav id="app-menu" className="app-menu" aria-label={t('app.shell.navigation')} hidden={narrow && !open}>
        {organization && (
          <>
            <OrganizationSwitcher organization={organization} />
            {props.products && <ProductSwitcher />}
          </>
        )}
        <UserMenu organization={organization} admin={admin} />
      </nav>
      {organization && approver && <ApprovalsLink organization={organization} count={approvals} narrow={narrow} />}
      {organization && <Bell organization={organization} unread={unread} />}
    </header>
  );
}
