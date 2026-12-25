/**
 * A list as a table; where it has less than 600 px, on a phone or beside something else, each row is a card with its
 * cells under each other, each under its column's name. It stays a table for a screen reader: the roles are written
 * out, since a browser takes them from what isn't drawn as a table.
 */
import { styled } from '@mui/material/styles';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import type { ReactNode, Ref } from 'react';
import { NARROW_PX } from '../shell/narrow';

/** A column: its name, or one that is only read out (a column of buttons). */
export type ListColumn = string | { label: string; hidden?: boolean };

const CARDS = `@container (max-width: ${NARROW_PX - 0.02}px)`;

const Frame = styled('div')(({ theme }) => ({
  position: 'relative',
  containerType: 'inline-size',
  border: '1px solid',
  borderColor: theme.vars?.palette.divider ?? theme.palette.divider,
  borderRadius: 10,
  overflowX: 'auto',
  '& tbody tr:last-of-type > td': { borderBottom: 0 },
  [CARDS]: {
    '& table, & tbody, & tbody tr': { display: 'block' },
    // Out of sight, still read out with each cell.
    '& thead': {
      position: 'absolute',
      width: 1,
      height: 1,
      overflow: 'hidden',
      clipPath: 'inset(50%)',
      whiteSpace: 'nowrap',
    },
    '& tbody tr': {
      padding: '12px 14px',
      borderBottom: '1px solid',
      borderColor: theme.vars?.palette.divider ?? theme.palette.divider,
    },
    '& tbody tr:last-of-type': { borderBottom: 0 },
    '& tbody td': { display: 'block', padding: '3px 0', border: 0, overflowWrap: 'anywhere' },
    '& tbody td[data-label]:not([data-actions])::before': {
      content: 'attr(data-label)',
      display: 'block',
      color: theme.vars?.palette.text.secondary ?? theme.palette.text.secondary,
      fontSize: '0.75rem',
      fontWeight: 550,
    },
    '& tbody td[data-actions]': { paddingTop: 8 },
    '& tbody td:empty': { display: 'none' },
  },
}));

export function ListTable(props: {
  /** Its name for a screen reader. */
  label: string;
  columns: readonly ListColumn[];
  className?: string;
  children: ReactNode;
}) {
  return (
    <Frame className={props.className}>
      <Table role="table" aria-label={props.label}>
        <TableHead role="rowgroup">
          <TableRow role="row">
            {props.columns.map((column) => {
              const { label, hidden = false } = typeof column === 'string' ? { label: column } : column;
              return (
                <TableCell key={label} role="columnheader" scope="col">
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

export function ListCell(props: {
  /** Its column's name, over it on a card. */
  label: string;
  /** The row's buttons: at the end of the row, and without the name on a card. */
  actions?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <TableCell
      role="cell"
      data-label={props.label}
      data-actions={props.actions ? '' : undefined}
      align={props.actions ? 'right' : 'left'}
      className={props.className}
      sx={props.actions ? { [CARDS]: { textAlign: 'left' } } : {}}
    >
      {props.children}
    </TableCell>
  );
}
