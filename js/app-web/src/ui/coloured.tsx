import Box from '@mui/material/Box';
import type { ReactNode } from 'react';

/** A small square of a colour; only seen, so what it stands for is said beside it. */
export function Swatch(props: { color: string }) {
  return (
    <Box
      component="span"
      aria-hidden="true"
      // A colour of the person's own, which may be the page's: an edge keeps it seen.
      sx={{
        flex: 'none',
        width: 12,
        height: 12,
        borderRadius: '4px',
        border: '1px solid',
        borderColor: 'control.border',
      }}
      style={{ backgroundColor: props.color }}
    />
  );
}

/**
 * The name of what has a colour of its own (a project, a client, a booking type), behind that colour; the name says it
 * all, so the colour is only seen.
 */
export function Coloured(props: { color: string | null; children: ReactNode }) {
  return (
    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
      {props.color && <Swatch color={props.color} />}
      <Box component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        {props.children}
      </Box>
    </Box>
  );
}
