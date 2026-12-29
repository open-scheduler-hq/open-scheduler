/**
 * The organization's navigation (M10 spec §2.4). On a desktop, a sidebar: the current product's pages, then the
 * organization's pages the person may open (People, Locations, Products, Advanced, Organization admin) and the other
 * workspaces. Collapsed, it's a strip of their icons, which leaves the page its room; the browser remembers which. On a
 * phone, a bar at the bottom with the product's first four pages, or three and "More", which opens the rest and the
 * organization's pages; two and "More" in a large text. The current product is the address's, else the one used last,
 * else the first.
 */
import MoreHorizOutlined from '@mui/icons-material/MoreHorizOutlined';
import BottomNavigation from '@mui/material/BottomNavigation';
import BottomNavigationAction from '@mui/material/BottomNavigationAction';
import Box from '@mui/material/Box';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import MuiLink from '@mui/material/Link';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import { styled } from '@mui/material/styles';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { type MouseEvent, type ReactNode, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { useI18n } from '../i18n/provider';
import { canWriteLocations } from '../people/directory';
import { nameOf } from '../plugins/load';
import { productBase, productPagePath } from '../products/addresses';
import { browserStorage, readRememberedProduct, rememberSidebar, sidebarCollapsed } from '../products/remembered';
import { type Shell, type ShownProduct, useShell } from '../products/shell-data';
import { useOnNavigation } from '../routing/on-navigation';
import { useSignedIn } from '../session/session';
import { CONTROL_TOUCH, TOUCH } from '../theme/theme';
import { FLOATING } from '../ui/floating';
import { HEADER_HEIGHT, PHONE_BAR_HEIGHT } from './heights';
import { NavIcon, SidebarIcon } from './icons';
import { lettersOf } from './letters';
import { NOT_ON_THE_SHEET } from './paper';

/**
 * The product the address is in, at its own pages or its workspace's (a link that books there or opens a proposal),
 * else the one used last, else the first shown; null without one.
 */
export function useCurrentProduct(shell: Shell | null): ShownProduct | null {
  const { pathname } = useLocation();
  const { session } = useSignedIn();
  if (!shell || shell.shown.length === 0) return null;
  const inAddress = shell.shown.find((item) => {
    const own = productBase(shell.organization, item.product.id);
    const workspace = `/o/${encodeURIComponent(shell.organization)}/w/${encodeURIComponent(item.workspace)}`;
    return [own, workspace].some((base) => pathname === base || pathname.startsWith(`${base}/`));
  });
  if (inAddress) return inAddress;
  const ids = shell.shown.map((item) => item.product.id);
  const remembered = readRememberedProduct(browserStorage(), session.user.id, shell.organization, ids);
  return shell.shown.find((item) => item.product.id === remembered) ?? shell.shown[0] ?? null;
}

interface Entry {
  key: string;
  to: string;
  label: string;
  /** Its icon's name (icons.tsx). */
  icon: string;
  /** What stands for it without its name, where others have the same icon. */
  letters?: string;
  /** Whether only the exact address marks it current (a product's home, at its base). */
  end?: boolean;
  /** Whether an address is one of the other pages of the area it opens: Members, of Organization admin. */
  holds?(pathname: string): boolean;
}

function productEntries(organization: string, current: ShownProduct, t: (key: string) => string): Entry[] {
  return current.pages.map((page) => ({
    key: `page:${page.id}`,
    to: productPagePath(organization, current.product, page.id),
    label: nameOf(t, page.label, 'page'),
    icon: page.icon,
    end: page.id === current.product.home,
  }));
}

function organizationEntries(shell: Shell, t: (key: string) => string): Entry[] {
  const base = `/o/${encodeURIComponent(shell.organization)}`;
  const entries: Entry[] = [];
  const add = (key: string, to: string, label: string, holds?: Entry['holds']) =>
    entries.push({ key, to: `${base}/${to}`, label, icon: key, ...(holds ? { holds } : {}) });
  const advanced = (pathname: string) => pathname.startsWith(`${base}/admin/advanced/`);
  const products = (pathname: string) => pathname === `${base}/admin/products`;
  if (shell.directory?.ready) {
    add('people', 'people', t('app.nav.people'));
    if (canWriteLocations(shell.directory)) add('locations', 'locations', t('app.nav.locations'));
  }
  if (shell.tenantAdmin) add('products', 'admin/products', t('app.nav.products'));
  if (shell.tenantAdmin || shell.workspaceAdmin)
    add('advanced', 'admin/advanced/workspaces', t('app.nav.advanced'), advanced);
  if (shell.tenantAdmin) {
    const others = (pathname: string) =>
      pathname.startsWith(`${base}/admin/`) && !advanced(pathname) && !products(pathname);
    add('admin', 'admin/organization', t('app.nav.organizationAdmin'), others);
  }
  return entries;
}

function workspaceEntries(shell: Shell): Entry[] {
  const base = `/o/${encodeURIComponent(shell.organization)}`;
  const letters = lettersOf(shell.others.map((workspace) => workspace.name));
  return shell.others.map((workspace, index) => ({
    key: `workspace:${workspace.id}`,
    to: `${base}/w/${encodeURIComponent(workspace.id)}`,
    label: workspace.name,
    icon: 'workspace',
    letters: letters[index],
  }));
}

/** The list of the workspaces without a product. Without products, the organization's own address shows it too. */
function workspaceList(shell: Shell, t: (key: string) => string): Entry {
  const base = `/o/${encodeURIComponent(shell.organization)}`;
  const products = shell.shown.length > 0;
  return {
    key: 'workspaces',
    to: `${base}/workspaces`,
    label: t(products ? 'app.nav.allOtherWorkspaces' : 'app.nav.allWorkspaces'),
    icon: 'workspace',
    holds: (pathname) => !products && pathname === base,
  };
}

/** Whether the address is an entry's page or one below it, as `NavLink` marks it. */
function isPage(entry: Entry, pathname: string): boolean {
  const { pathname: to } = new URL(entry.to, 'http://app'); // as the address has it: `ü` is `%C3%BC` there
  return pathname === to || (!entry.end && pathname.startsWith(`${to}/`));
}

/** How the navigation marks an entry: the present page, or the part of the app the present page is in. */
function currentOf(entry: Entry, pathname: string): 'page' | 'true' | undefined {
  if (isPage(entry, pathname)) return 'page';
  return entry.holds?.(pathname) ? 'true' : undefined;
}

const EntryButton = styled(ListItemButton)(({ theme }) => ({
  gap: 10,
  marginBottom: 2,
  padding: '2px 10px',
  fontSize: '0.875rem',
  color: theme.vars?.palette.text.primary,
  '&[aria-current]': {
    backgroundColor: theme.vars?.palette.action.selected,
    color: theme.vars?.palette.primary.main,
    fontWeight: 550,
    '& svg, & [data-initials]': { color: theme.vars?.palette.primary.main },
    '& [data-initials]': { backgroundColor: theme.vars?.palette.background.paper },
  },
})) as typeof ListItemButton;

/** An entry's letters in the place of its icon. */
const Letters = styled('span')(({ theme }) => ({
  display: 'grid',
  placeItems: 'center',
  width: 24,
  height: 24,
  margin: '0 -2.5px', // as wide as the icons beside it take
  borderRadius: 6,
  fontSize: '0.6875rem',
  fontWeight: 600,
  backgroundColor: theme.vars?.palette.action.selected,
  '&::before': { content: 'attr(data-initials)' },
}));

interface EntriesProps {
  entries: readonly Entry[];
  labelledBy?: string;
  /** Only the icons; an entry's name stands beside its icon while it is pointed at or has the focus. */
  collapsed?: boolean;
  onChosen?(): void;
}

function Entries(props: EntriesProps) {
  const { pathname } = useLocation();
  const { collapsed = false } = props;
  return (
    <List disablePadding aria-labelledby={props.labelledBy}>
      {props.entries.map((entry) => {
        const button = (
          <EntryButton
            component={Link}
            to={entry.to}
            aria-current={currentOf(entry, pathname)}
            onClick={props.onChosen}
          >
            <ListItemIcon>
              {collapsed && entry.letters ? (
                <Letters aria-hidden="true" data-initials={entry.letters} />
              ) : (
                <NavIcon name={entry.icon} sx={{ fontSize: 19 }} />
              )}
            </ListItemIcon>
            {!collapsed && (
              <ListItemText disableTypography primary={entry.label} sx={{ my: 0.5, overflowWrap: 'anywhere' }} />
            )}
          </EntryButton>
        );
        return (
          <ListItem key={entry.key} disablePadding>
            {collapsed ? (
              <Tooltip title={entry.label} placement="right" enterDelay={100}>
                {button}
              </Tooltip>
            ) : (
              button
            )}
          </ListItem>
        );
      })}
    </List>
  );
}

const HEADING = { px: 1.25, mb: 0.75, fontSize: '0.75rem', fontWeight: 550, color: 'text.secondary' } as const;

/** A group's name; collapsed, it's only heard, and a line stands in its place, so the icons stay where they are. */
function GroupName(props: { id?: string; collapsed?: boolean; children: ReactNode }) {
  return (
    <Typography component="h2" id={props.id} sx={HEADING}>
      {props.collapsed ? (
        <>
          <Box component="span" className="group-line" aria-hidden="true" />
          <span className="visually-hidden">{props.children}</span>
        </>
      ) : (
        props.children
      )}
    </Typography>
  );
}

/** A group's name that leads somewhere: easier to hit than its small letters are high, in the room around it. */
const GroupLink = styled(MuiLink)(({ theme }) => ({
  display: 'inline-block',
  margin: '-6px 0',
  padding: '6px 0',
  [TOUCH]: { marginTop: -16, paddingTop: 16 },
  '&[aria-current]': { color: theme.vars?.palette.primary.main },
})) as typeof MuiLink;

/** The organization's own pages and the workspaces without a product: the navigation's second and third groups. */
function OrganizationGroups(props: { shell: Shell; collapsed?: boolean; onChosen?(): void }) {
  const { t } = useI18n();
  const { pathname } = useLocation();
  const { shell, collapsed = false, onChosen } = props;
  const organization = organizationEntries(shell, t);
  const others = workspaceEntries(shell);
  const heading = shell.shown.length > 0 ? t('app.nav.otherWorkspaces') : t('app.nav.workspaces');
  // The group's name leads to their list; collapsed, an icon does, the last one: the others stay where they are.
  const list = workspaceList(shell, t);
  const shown = collapsed ? [...others, list] : others;
  return (
    <>
      {organization.length > 0 && (
        <div>
          <GroupName collapsed={collapsed}>{t('app.shell.organization')}</GroupName>
          <Entries entries={organization} collapsed={collapsed} onChosen={onChosen} />
        </div>
      )}
      {others.length > 0 && (
        <div>
          <GroupName id="sidebar-others" collapsed={collapsed}>
            {collapsed ? (
              heading
            ) : (
              <GroupLink
                component={Link}
                to={list.to}
                aria-current={currentOf(list, pathname)}
                underline="hover"
                color="inherit"
                onClick={onChosen}
              >
                {heading}
              </GroupLink>
            )}
          </GroupName>
          <Entries entries={shown} labelledBy="sidebar-others" collapsed={collapsed} onChosen={onChosen} />
        </div>
      )}
    </>
  );
}

/** The room beside the entries, and theirs beside their icons: collapsed, what is left is as wide as an icon. */
const EDGE = 12;
const EDGE_TABLET = 8;
const COLLAPSED = 39 + 1; // an icon with an entry's own room, and the sidebar's line

/** The button's height and width: over the entries' icons, in the same place whether they have their names or not. */
const TOGGLE = 34;

const Side = styled('div')(({ theme }) => ({
  position: 'sticky',
  top: HEADER_HEIGHT,
  flex: 'none',
  width: '15rem',
  height: `calc(100dvh - ${HEADER_HEIGHT}px)`,
  overflowY: 'auto',
  display: 'flex',
  flexDirection: 'column',
  gap: 20,
  padding: `10px ${EDGE}px 12px`,
  borderRight: `1px solid ${theme.vars?.palette.divider}`,
  backgroundColor: theme.vars?.palette.background.side,
  // A tablet held upright: the page needs the room more.
  [theme.breakpoints.down('md')]: { width: '13rem', paddingInline: EDGE_TABLET },
  '&[data-collapsed]': {
    width: COLLAPSED + 2 * EDGE,
    // A mouse's scroll bar would take half of it; the wheel and the keys still scroll.
    scrollbarWidth: 'none',
    '&::-webkit-scrollbar': { display: 'none' }, // Safari before 18.2
    [theme.breakpoints.down('md')]: { width: COLLAPSED + 2 * EDGE_TABLET },
  },
  // The first group's name stands beside the button.
  '& > button + div > h2': {
    display: 'flex',
    alignItems: 'center',
    minHeight: TOGGLE,
    [TOUCH]: { minHeight: CONTROL_TOUCH },
  },
  '&:not([data-collapsed]) > button + div > h2': { paddingLeft: TOGGLE + 8 },
  '& .group-line': {
    display: 'inline-block',
    width: '100%',
    verticalAlign: 'middle',
    borderTop: `1px solid ${theme.vars?.palette.divider}`,
  },
  '& > button + div .group-line': { display: 'none' },
  ...NOT_ON_THE_SHEET,
}));

export function Sidebar() {
  const { t } = useI18n();
  const { session } = useSignedIn();
  const shell = useShell();
  const current = useCurrentProduct(shell);
  const [collapsed, setCollapsed] = useState(() => sidebarCollapsed(browserStorage(), session.user.id));
  if (!shell) return null;
  const pages = current ? productEntries(shell.organization, current, t) : [];
  const look = { 'data-collapsed': collapsed ? '' : undefined };
  // Its column is there before its entries are, or the page would jump aside when they come. They come together: one
  // that came late would push the others away from under the pointer.
  if (!shell.settled) return <Side aria-hidden="true" {...look} />;
  if (pages.length === 0 && organizationEntries(shell, t).length === 0 && shell.others.length === 0) return null;
  const change = collapsed ? t('app.nav.expand') : t('app.nav.collapse');
  return (
    <Side as="nav" aria-label={t('app.nav.label')} {...look}>
      <Tooltip title={change} placement="right">
        <IconButton
          aria-label={change}
          onClick={() => {
            rememberSidebar(browserStorage(), session.user.id, !collapsed);
            setCollapsed(!collapsed);
          }}
          sx={{
            position: 'absolute',
            top: 10,
            left: { xs: EDGE_TABLET + 2.5, md: EDGE + 2.5 },
            width: TOGGLE,
            height: TOGGLE,
            color: 'text.secondary',
            // Larger for a finger, over the same place.
            [TOUCH]: { width: CONTROL_TOUCH, height: CONTROL_TOUCH, ml: `${(TOGGLE - CONTROL_TOUCH) / 2}px` },
          }}
        >
          <SidebarIcon sx={{ fontSize: 19 }} />
        </IconButton>
      </Tooltip>
      {current && (
        <div>
          <GroupName collapsed={collapsed}>{nameOf(t, current.product.name, 'product')}</GroupName>
          <Entries entries={pages} collapsed={collapsed} />
        </div>
      )}
      <OrganizationGroups shell={shell} collapsed={collapsed} />
    </Side>
  );
}

/** How many of a product's pages the bar shows itself: four, or three and "More" when there are more. */
export const PHONE_PAGES = 4;

/**
 * In a larger text the bar has three entries at most, "More" with them, and in their wider parts the names grow a
 * little: four can't without a break in a word. `em` is the size of the browser's text: a phone 390 px wide from about
 * 125% on, one of 320 px at anything above the usual size.
 */
const LARGE_TEXT = '(max-width: 19.9em)';
const LARGE_ENTRIES = 3;
/**
 * The names' size: up to 125% of the usual, where two lines of them are as high as the bar's room for them
 * (`SECOND_LINE`), and on a narrower phone what the longest name's word has room for ("Genehmigungen").
 */
const NAME_SIZE = {
  usual: 'min(0.6875rem, max(11px, 2.85vw))',
  large: 'min(0.6875rem, clamp(11px, 3.8vw, 13.75px))',
};
/** The icons' size, whatever the text's: the bar takes no more of the phone's height. */
const ICON_SIZE = 24;

/**
 * At the window's bottom edge from its first paint, however short the page is: it's the last part of a column at least
 * as high as the window (frame.tsx), so it comes after the page's last line and never over it. A phone's own bar (the
 * line one swipes home with) stands in the room `safe-area-inset-bottom` leaves.
 */
const Bar = styled('div')(({ theme }) => ({
  position: 'sticky',
  bottom: 0,
  zIndex: theme.zIndex.appBar,
  minHeight: PHONE_BAR_HEIGHT,
  boxSizing: 'content-box',
  paddingBottom: 'env(safe-area-inset-bottom, 0px)',
  borderTop: `1px solid ${theme.vars?.palette.divider}`,
  backgroundColor: theme.vars?.palette.background.paper,
  ...NOT_ON_THE_SHEET,
}));

const BarAction = styled(BottomNavigationAction)({
  '& .MuiSvgIcon-root': { fontSize: ICON_SIZE },
  minWidth: 0,
  maxWidth: 'none',
  // The icons in one line, also where one name takes two.
  justifyContent: 'flex-start',
  gap: 3,
  padding: '9px 4px 6px',
  '& .MuiBottomNavigationAction-label': {
    maxWidth: '100%',
    fontWeight: 550,
    lineHeight: 1.2,
    textAlign: 'center',
    // A name that is too long for its part of the bar goes on, hyphenated, on a second line.
    hyphens: 'auto',
    overflowWrap: 'anywhere',
    '&, &.Mui-selected': { fontSize: NAME_SIZE.usual, [`@media ${LARGE_TEXT}`]: { fontSize: NAME_SIZE.large } },
  },
}) as typeof BottomNavigationAction;

export function PhoneBar() {
  const { t } = useI18n();
  const shell = useShell();
  const current = useCurrentProduct(shell);
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const large = useMediaQuery(LARGE_TEXT, { noSsr: true });
  const close = () => setOpen(false);
  useOnNavigation(close);
  if (!shell) return null;
  // Empty until all of it is known: an entry coming late would push "More" away from under a finger.
  if (!shell.settled) return <Bar aria-hidden="true" />;
  const pages = current ? productEntries(shell.organization, current, t) : [];
  const others = shell.others.length > 0 ? [workspaceList(shell, t), ...workspaceEntries(shell)] : [];
  const beside = [...organizationEntries(shell, t), ...others];
  const most = large ? LARGE_ENTRIES : PHONE_PAGES;
  // In a large text "More" counts among the entries.
  const fits = pages.length + (large && beside.length > 0 ? 1 : 0) <= most;
  const inBar = fits ? pages : pages.slice(0, most - 1);
  const rest = fits ? [] : pages.slice(most - 1);
  const under = [...rest, ...beside];
  if (inBar.length === 0 && under.length === 0) return null;
  const here = inBar.find((entry) => currentOf(entry, pathname))?.key;
  const more = under.some((entry) => currentOf(entry, pathname)) ? 'more' : null;
  return (
    <>
      <Bar as="nav" aria-label={t('app.nav.label')}>
        <BottomNavigation
          showLabels
          value={here ?? more}
          sx={{ bgcolor: 'transparent', height: 'auto', minHeight: PHONE_BAR_HEIGHT }}
        >
          {inBar.map((entry) => (
            <BarAction
              key={entry.key}
              value={entry.key}
              component={NavLink}
              to={entry.to}
              end={entry.end ?? false}
              label={entry.label}
              icon={<NavIcon name={entry.icon} />}
            />
          ))}
          {under.length > 0 && (
            <BarAction
              value="more"
              label={t('app.nav.more')}
              icon={<MoreHorizOutlined />}
              aria-haspopup="dialog"
              aria-expanded={open}
              onClick={(event: MouseEvent<HTMLElement>) => {
                // The sheet gives the focus back to what had it: in Safari a pressed button has none by itself.
                event.currentTarget.focus();
                setOpen(true);
              }}
            />
          )}
        </BottomNavigation>
      </Bar>
      <Drawer
        {...FLOATING}
        anchor="bottom"
        open={open}
        onClose={close}
        slotProps={{
          paper: {
            'aria-label': t('app.nav.more'),
            sx: {
              p: 2,
              pb: 'calc(24px + env(safe-area-inset-bottom, 0px))',
              maxHeight: '80dvh',
              borderRadius: '16px 16px 0 0',
            },
          },
        }}
      >
        <Box
          aria-hidden="true"
          sx={{ flex: 'none', width: 36, height: 4, mx: 'auto', mb: 2, borderRadius: 2, bgcolor: 'divider' }}
        />
        <Box component="nav" aria-label={t('app.nav.label')} sx={{ display: 'grid', gap: 2 }}>
          {rest.length > 0 && <Entries entries={rest} onChosen={close} />}
          <OrganizationGroups shell={shell} onChosen={close} />
        </Box>
      </Drawer>
    </>
  );
}
