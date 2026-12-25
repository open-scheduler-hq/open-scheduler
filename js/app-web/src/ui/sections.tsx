/**
 * Pages that belong together (the settings, an admin area): their names beside the open one. Where there is no room
 * for that, on a phone or a tablet beside the sidebar, they stand above it in one line, which scrolls sideways by
 * itself and shows the open one.
 */
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { type ReactNode, useEffect, useId, useRef } from 'react';
import { NavLink, useLocation } from 'react-router';
import { CONTROL_TOUCH } from '../theme/theme';

export interface SectionLink {
  to: string;
  label: string;
}

export interface SectionLinks {
  title?: string | undefined;
  links: readonly SectionLink[];
}

/** Where the names stand over the open page, in one line. */
export const LINE = '@container (max-width: 639.98px)';

/** From the window's left edge on, as the other pages beside the side bar; the open page no wider than those' lists. */
const Room = styled('div')({ containerType: 'inline-size' });

const Columns = styled('div')({
  display: 'grid',
  gridTemplateColumns: '14rem minmax(0, 70rem)',
  gap: 24,
  paddingInline: 16,
  [LINE]: { gridTemplateColumns: 'minmax(0, 1fr)', gap: 0, paddingInline: 0 },
});

const Nav = styled('nav')({
  position: 'relative', // what only a screen reader sees stays inside the line
  paddingBlock: '24px 16px',
  '& > h2': { padding: '0 0 8px' },
  '& h3': { padding: '0 12px 6px' },
  [LINE]: {
    display: 'flex',
    gap: 4,
    padding: '4px 8px',
    overflowX: 'auto',
    scrollPaddingInlineStart: '7rem', // a link reached by keyboard comes out from under its group's name
    borderBottom: '1px solid var(--mui-palette-divider)',
    // What all of them are about is read out, not seen: the room is for the groups' names, each before its links.
    '& > h2': {
      position: 'absolute',
      width: 1,
      height: 1,
      padding: 0,
      overflow: 'hidden',
      clipPath: 'inset(50%)',
      whiteSpace: 'nowrap',
    },
  },
});

const Group = styled('div')({
  '& + &': { marginTop: 18 },
  '& ul': { display: 'grid', gap: 2 },
  [LINE]: {
    flex: 'none',
    '& + &': { marginTop: 0, paddingInlineStart: 4, borderInlineStart: '1px solid var(--mui-palette-divider)' },
    display: 'flex',
    alignItems: 'center',
    '& ul': { display: 'flex' },
    // It stays at the line's edge while its group's links move past under it.
    '& h2, & h3': {
      position: 'sticky',
      insetInlineStart: -8, // the browser counts from inside the line's padding
      zIndex: 1,
      flex: 'none',
      maxWidth: '7rem',
      padding: '0 8px 0 16px',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      backgroundColor: 'var(--mui-palette-background-default)',
    },
  },
});

const Entry = styled(ListItemButton)({
  padding: '2px 12px',
  overflowWrap: 'anywhere',
  color: 'var(--mui-palette-text-primary)',
  '&[aria-current="page"]': {
    backgroundColor: 'var(--mui-palette-action-selected)',
    color: 'var(--mui-palette-primary-main)',
    fontWeight: 550,
  },
  [LINE]: { minHeight: CONTROL_TOUCH, whiteSpace: 'nowrap' },
}) as typeof ListItemButton;

/** The pages inside have the edges of their column, not of a window. */
const Open = styled('div')({
  minWidth: 0,
  '& main': { maxWidth: 'none', margin: 0, padding: '20px 0 32px' },
  [LINE]: { '& main': { padding: '16px 12px 32px' } },
});

export function Sections(props: {
  /** The navigation's name. */
  label: string;
  /** What the groups are about (the organization): then their titles stand under it. */
  title?: string | undefined;
  groups: readonly SectionLinks[];
  children: ReactNode;
}) {
  const id = useId();
  const nav = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const count = props.groups.reduce((sum, group) => sum + group.links.length, 0);
  // The line alone moves, never the page. Again with each page, and when more sections come (the plugins' own do).
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    const line = nav.current;
    const link = line?.querySelector('[aria-current="page"]');
    if (!line || !link) return;
    // In the middle of the room beside its group's name, which stays at the line's edge; a long one from its start.
    const name = link.closest('ul')?.previousElementSibling?.getBoundingClientRect().width ?? 0;
    const [open, room] = [link.getBoundingClientRect(), line.getBoundingClientRect()];
    const from = room.left + name;
    line.scrollLeft += Math.min(open.left - from, open.left + open.width / 2 - (from + room.right) / 2);
  }, [pathname, count]);
  const level = props.title === undefined ? 'h2' : 'h3';
  return (
    <Room>
      <Columns>
        <Nav ref={nav} aria-label={props.label}>
          {props.title !== undefined && <Title component="h2">{props.title}</Title>}
          {props.groups.map((group, index) => {
            const title = `${id}-${index}`;
            return (
              <Group key={group.links[0]?.to ?? title}>
                {group.title !== undefined && (
                  <Title component={level} id={title}>
                    {group.title}
                  </Title>
                )}
                <List disablePadding {...(group.title === undefined ? {} : { 'aria-labelledby': title })}>
                  {group.links.map((link) => (
                    <ListItem key={link.to} disablePadding>
                      <Entry component={NavLink} to={link.to}>
                        {link.label}
                      </Entry>
                    </ListItem>
                  ))}
                </List>
              </Group>
            );
          })}
        </Nav>
        <Open>{props.children}</Open>
      </Columns>
    </Room>
  );
}

const Title = styled(Typography)({
  padding: '0 12px 6px',
  fontSize: '0.75rem',
  fontWeight: 550,
  letterSpacing: 0,
  color: 'var(--mui-palette-text-secondary)',
}) as typeof Typography;
