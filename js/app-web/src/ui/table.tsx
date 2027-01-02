/**
 * A list as a table; where it has less than 600 px, on a phone or beside something else, each row is a card. Its first
 * cell is the card's title; the others follow, each under its column's name, as many beside each other as fit; its
 * buttons stand last, or beside the title where a card has the room. A cell with nothing in it, or a dash, takes none.
 * It stays a table for a screen reader: the roles are written out, since a browser takes them from what isn't drawn as
 * a table, and what a card leaves out is still read, so every cell keeps its column.
 */
import { styled } from '@mui/material/styles';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import type { ReactNode, Ref } from 'react';
import { NARROW_PX } from '../shell/narrow';

/** A column: its name; `hidden`: one only read out (a column of buttons); `number`: its numbers stand at the right. */
export type ListColumn = string | { label: string; hidden?: boolean; number?: boolean };

const CARDS = `@container (max-width: ${NARROW_PX - 0.02}px)`;
/** From how many columns on a table's stand closer still there. */
const MANY = 8;
/** A table beside the administration's navigation on a laptop: its columns stand closer together. */
const CLOSE = `@container (min-width: ${NARROW_PX}px) and (max-width: 799.98px)`;

const LINES = `@container (min-width: ${NARROW_PX}px)`;

/**
 * For what is around a list of fewer columns with long words, in German say: there its cells stand as close as those of
 * many, but for the table's own edges.
 */
export const CLOSER = {
  [CLOSE]: {
    '& :is(th, td):not(:first-of-type)': { paddingInlineStart: '6px' },
    '& :is(th, td):not(:last-of-type)': { paddingInlineEnd: '6px' },
  },
} as const;

/** At most this much for a column, so that a few of them don't stand far apart; but as wide as on a laptop's page. */
const widthOf = (columns: number) => `max(71rem, ${columns * 28}rem)`;

/** Cards beside the administration's navigation on a small laptop: a row's buttons fit on the title's line. */
const WIDE_CARDS = `@container (min-width: 440px) and (max-width: ${NARROW_PX - 0.02}px)`;

/** Out of sight and out of the way, still read out. */
const UNSEEN = {
  position: 'absolute',
  width: 1,
  minWidth: 0,
  height: 1,
  padding: 0,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
} as const;

const Frame = styled('div')(({ theme }) => ({
  position: 'relative',
  containerType: 'inline-size',
  border: '1px solid',
  borderColor: theme.vars?.palette.divider ?? theme.palette.divider,
  borderRadius: 10,
  overflowX: 'auto',
  '& tbody tr:last-of-type > :is(td, th)': { borderBottom: 0 },
  // Across a wide window, the line under the pointer from its name to its actions.
  [LINES]: { '@media (hover: hover)': { '& tbody tr:hover': { backgroundColor: 'var(--mui-palette-action-hover)' } } },
  // A row's name looks like the look's own link (theme.ts, `MuiLink`): a line under the pointer only. A link in a
  // sentence is MUI's with `underline="always"`: its color alone doesn't tell it from the words around it.
  '& tbody a:not([class*="Mui"], :hover)': { textDecoration: 'none' },
  [CLOSE]: {
    '& :is(th, td)': { paddingInline: 10 },
    // Many of them, as a report's numbers, closer still, but for the space at the table's own edges.
    '&[data-many] :is(th, td):not(:first-child)': { paddingInlineStart: 6 },
    '&[data-many] :is(th, td):not(:last-child)': { paddingInlineEnd: 6 },
  },
  [CARDS]: {
    '& table, & tbody': { display: 'block' },
    '& thead': UNSEEN,
    '& tbody tr': {
      display: 'flex',
      flexWrap: 'wrap',
      gap: '2px 12px',
      padding: '10px 14px 12px',
      borderBottom: '1px solid',
      borderColor: theme.vars?.palette.divider ?? theme.palette.divider,
    },
    '& tbody tr:last-of-type': { borderBottom: 0 },
    '& tbody :is(td, th)': { display: 'block', border: 0, overflowWrap: 'anywhere', textAlign: 'left' },
    // `:where` leaves a list that lays its cards out itself (its own `th`, a class) the last word.
    '& tbody :where(td, th)': { flex: '0 1 auto', minWidth: '4.5rem', maxWidth: '100%', padding: '3px 0' },
    '& tbody :where(td:not([data-label]), td[data-actions])': { flexBasis: '100%' },
    '& tbody :where(tr > :first-child[data-label])': { flexBasis: '100%', fontWeight: 600 },
    '& tbody :is(td, th)[data-label]:not([data-actions])::before': {
      content: 'attr(data-label)',
      display: 'block',
      color: theme.vars?.palette.text.secondary ?? theme.palette.text.secondary,
      fontSize: '0.75rem',
      fontWeight: 550,
    },
    '& tbody tr > :first-child[data-label]::before': { display: 'none' },
    // "3" alone says nothing: "Row 3".
    '& tbody tr > :first-child[data-number]::before': {
      content: "attr(data-label) ' '",
      display: 'inline',
      color: 'inherit',
      font: 'inherit',
    },
    '& tbody td[data-actions]': { paddingTop: 8 },
    '& tbody :is(td, th):is(:empty, [data-none])': UNSEEN,
  },
  [WIDE_CARDS]: {
    '& tbody tr > :first-child[data-label]:has(~ [data-actions])': {
      order: -3,
      flex: '1 1 8rem',
      alignSelf: 'center',
    },
    '& tbody tr > td[data-actions]': {
      order: -2,
      flex: '0 1 auto',
      maxWidth: 'calc(100% - 8rem - 12px)',
      paddingTop: 0,
      textAlign: 'right',
    },
    // Ends their line: the values stand under both.
    '& tbody tr:has(> [data-actions])::after': { content: '""', order: -1, flexBasis: '100%' },
  },
}));

export function ListTable(props: {
  /** Its name for a screen reader. */
  label: string;
  columns: readonly ListColumn[];
  /**
   * It scrolls by itself, in the height that `className` gives it: so what it scrolls in is a stop for the keyboard, by
   * this name, and the table in it keeps its own.
   */
  scrolls?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Frame
      {...(props.scrolls && { tabIndex: 0, role: 'group', 'aria-label': props.scrolls })}
      className={props.className}
      data-many={props.columns.length >= MANY || undefined}
      sx={{ maxWidth: widthOf(props.columns.length) }}
    >
      <Table role="table" aria-label={props.label}>
        <TableHead role="rowgroup">
          <TableRow role="row">
            {props.columns.map((column) => {
              const { label, hidden = false, number = false } = typeof column === 'string' ? { label: column } : column;
              return (
                <TableCell key={label} role="columnheader" scope="col" align={number ? 'right' : 'left'}>
                  {hidden ? <span className="visually-hidden">{label}</span> : label}
                </TableCell>
              );
            })}
          </TableRow>
        </TableHead>
        <TableBody role="rowgroup">{props.children}</TableBody>
      </Table>
    </Frame>
  );
}

export function ListRow(props: {
  /** What the row is about, on it as `data-row`: where the focus goes after an action (admin/list.tsx). */
  rowKey?: string;
  className?: string;
  ref?: Ref<HTMLTableRowElement>;
  children: ReactNode;
}) {
  return (
    <TableRow ref={props.ref} role="row" data-row={props.rowKey} className={props.className}>
      {props.children}
    </TableRow>
  );
}

/** Whether a cell says that there is nothing: it holds nothing, or a dash. */
export const isNothing = (content: ReactNode) =>
  content === undefined || content === null || content === false || content === '' || content === '–';

export function ListCell(props: {
  /** Its column's name, over it on a card; none for a cell over several columns. */
  label?: string;
  /** The row's buttons: at the end of the row, and without the name on a card. */
  actions?: boolean;
  /** What the row is called: its header, read out with each of its cells. */
  rowHeader?: boolean;
  /** A number, at the right of its column (`ListColumn`'s `number`). */
  number?: boolean;
  /** The columns it takes (a form in the place of its row). */
  span?: number;
  title?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <TableCell
      {...(props.rowHeader ? { component: 'th', scope: 'row', role: 'rowheader' } : { role: 'cell' })}
      data-label={props.label}
      data-actions={props.actions ? '' : undefined}
      data-none={isNothing(props.children) ? '' : undefined}
      data-number={typeof props.children === 'number' ? '' : undefined}
      align={props.actions || props.number ? 'right' : 'left'}
      colSpan={props.span}
      title={props.title}
      className={props.className}
    >
      {props.children}
    </TableCell>
  );
}
