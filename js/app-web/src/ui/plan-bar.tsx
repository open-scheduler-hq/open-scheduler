/**
 * The bar in a plan's frame, over it, where the page brings its own (Equipment's pages, a Gantt plan): it looks like
 * the toolbar that the timeline and the calendar draw themselves (Leave's Team calendar), with the same things in the
 * same places: Today, Back and Forward, the name of the period, and then what else the page has.
 */
import ChevronLeftOutlined from '@mui/icons-material/ChevronLeftOutlined';
import ChevronRightOutlined from '@mui/icons-material/ChevronRightOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import { styled } from '@mui/material/styles';
import Tooltip from '@mui/material/Tooltip';
import type { ReactNode } from 'react';
import { NARROWEST } from './plan-page';

export const Bar = styled('div')(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  padding: '6px 8px',
  [theme.breakpoints.down('sm')]: { paddingInline: 6 },
  borderBottom: `1px solid ${theme.vars?.palette.divider ?? theme.palette.divider}`,
  '& .MuiButton-root, & .MuiToggleButton-root': { paddingInline: 12, fontWeight: 400 },
  // A picture has the edge its neighbours have.
  '& .MuiIconButton-root': {
    border: '1px solid var(--mui-palette-control-quiet)',
    color: 'var(--mui-palette-text-primary)',
    '&:hover': { borderColor: 'var(--mui-palette-control-quietHover)' },
    '&.Mui-disabled': { borderColor: 'var(--mui-palette-divider)', color: 'var(--mui-palette-text-disabled)' },
  },
  // Two lines there too: the words keep their size and get closer to their buttons' edges.
  [`@media ${NARROWEST}`]: { gap: 6, '& .MuiButton-root, & .MuiToggleButton-root': { paddingInline: 9 } },
}));

/**
 * A picture as a button among the others of the bar. Its name shows under the mouse as that of every picture in the
 * app, and while it is off too: what is around the button hears the mouse then.
 */
export function BarIcon(props: { label: string; disabled?: boolean; onClick(): void; children: ReactNode }) {
  return (
    <Tooltip title={props.label}>
      {/* The button has the name; the tooltip would give it to what is around it as well. */}
      <Box component="span" aria-label={undefined} sx={{ display: 'inline-flex', flex: 'none' }}>
        <IconButton aria-label={props.label} disabled={props.disabled ?? false} onClick={props.onClick}>
          {props.children}
        </IconButton>
      </Box>
    </Tooltip>
  );
}

/** Today, Back and Forward. */
export function Moves(props: {
  /** What the three are for. */
  label: string;
  today: string;
  back: string;
  forward: string;
  onToday(): void;
  /** -1: back. */
  onStep(by: 1 | -1): void;
  /** On a phone, what follows goes to the line's end. */
  apart?: boolean;
}) {
  return (
    <Box
      role="group"
      aria-label={props.label}
      // Closer together on a phone, which has two lines for all there is in the bar.
      sx={{ display: 'flex', gap: { xs: 0.5, sm: 1 }, ...(props.apart && { mr: { xs: 'auto', sm: 0 } }) }}
    >
      <Button onClick={props.onToday}>{props.today}</Button>
      <BarIcon label={props.back} onClick={() => props.onStep(-1)}>
        <ChevronLeftOutlined fontSize="small" />
      </BarIcon>
      <BarIcon label={props.forward} onClick={() => props.onStep(1)}>
        <ChevronRightOutlined fontSize="small" />
      </BarIcon>
    </Box>
  );
}
