/**
 * A row of buttons, the main one first: it wraps on a phone. In a dialog they stand at the right, the main one
 * outermost; the keyboard still reaches the main one first.
 */
import { styled } from '@mui/material/styles';
import type { ReactNode } from 'react';

const Row = styled('div')({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  '[role="dialog"] &': { flexDirection: 'row-reverse', marginTop: 4 },
});

/**
 * Buttons that belong to one part of a page or a form (a stage's, a month's): in the order they are read, in a dialog
 * too.
 */
export const PartActions = styled('div')({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 });

export function Actions(props: { children: ReactNode; className?: string }) {
  return <Row className={props.className ? `actions ${props.className}` : 'actions'}>{props.children}</Row>;
}

/**
 * Several parts with `Actions` of their own (decide it, hand it over): all their buttons in one row, what a part has
 * before them (a comment) over it, and what it says after them (a refusal) under it. The main part comes first.
 */
export const JoinedActions = styled('div')({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  '[role="dialog"] &': { flexDirection: 'row-reverse' },
  // Twice: over what a part and its row say of themselves.
  '&& > *, && > * > .actions': { display: 'contents' },
  '& > * > :not(.actions)': { width: '100%' },
  '& > * > .actions > *': { order: 1 },
  '& > * > .actions ~ *': { order: 2 },
});
