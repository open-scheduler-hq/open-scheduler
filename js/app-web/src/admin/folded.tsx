/**
 * A part of a page that starts folded: what is over, a comment few people write. The browser's own, so it's found by
 * its search too.
 */
import { styled } from '@mui/material/styles';
import type { ReactNode } from 'react';

const Details = styled('details')(({ theme }) => {
  const { palette } = theme.vars ?? theme;
  return {
    '& > summary': {
      width: 'fit-content',
      paddingBlock: 7,
      borderRadius: 6,
      cursor: 'pointer',
      ...theme.typography.button,
      color: palette.text.secondary,
      '@media (pointer: coarse)': { paddingBlock: 12 },
    },
    '& > summary:hover': { color: palette.text.primary },
    '&[open] > summary': { marginBottom: 6 },
  };
});

export function Folded(props: {
  summary: string;
  className?: string;
  /** Unfolded from the start: something in it is set. */
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <Details className={props.className} open={props.open || undefined}>
      <summary>{props.summary}</summary>
      {props.children}
    </Details>
  );
}
