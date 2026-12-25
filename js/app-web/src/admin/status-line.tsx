/**
 * The line that says what an action did ("Saved.", "Moved Lab 1."): read out when there is a pause, and able to take
 * the focus when what had it is gone. It is there from the start, since a live region that appears with its text isn't
 * always read out; empty, it takes no room.
 */
import { styled } from '@mui/material/styles';
import type { ReactNode, Ref } from 'react';
import { Spoken } from '../ui/spoken';

const Line = styled('p')(({ theme }) => ({
  margin: '0 0 12px',
  padding: '8px 14px',
  borderRadius: 10,
  color: theme.vars?.palette.text.primary ?? theme.palette.text.primary,
  backgroundColor: 'var(--mui-palette-Alert-infoStandardBg)',
  overflowWrap: 'anywhere',
  '&:empty': { margin: 0, padding: 0 },
}));

export function StatusLine(props: { ref?: Ref<HTMLParagraphElement>; className?: string; children: ReactNode }) {
  return (
    <Line role="status" tabIndex={-1} ref={props.ref} className={props.className}>
      <Spoken>{props.children}</Spoken>
    </Line>
  );
}
