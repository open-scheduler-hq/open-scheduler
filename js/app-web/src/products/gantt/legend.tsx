/**
 * What the colors of the bars mean (M12 spec §5.1), at the foot of the plan's frame as long as they mean something: a
 * swatch and its word. Of the colors that are there now.
 */
import Box from '@mui/material/Box';
import { Coloured } from '../../ui/coloured';
import type { Meaning } from './shown';

export function Legend(props: { label: string; meanings: readonly Meaning[]; framed: boolean }) {
  if (props.meanings.length === 0) return null;
  return (
    <Box
      component="ul"
      aria-label={props.label}
      sx={{
        listStyle: 'none',
        m: 0,
        px: props.framed ? 1.5 : 0.25,
        py: 0.75,
        display: 'flex',
        flexWrap: 'wrap',
        columnGap: 2,
        rowGap: 0.25,
        color: 'text.secondary',
        fontSize: '0.8125rem',
        // Whole pixels: the chart over it has the rest of the frame.
        lineHeight: '20px',
        // A plan may have many choices: they take no more than a few lines from it.
        maxHeight: '4.75rem',
        overflowY: 'auto',
        ...(props.framed && { borderTop: 1, borderColor: 'divider' }),
      }}
    >
      {props.meanings.map(({ key, color, label }) => (
        <Box component="li" key={key} sx={{ display: 'flex', minWidth: 0 }}>
          <Coloured color={color}>{label}</Coloured>
        </Box>
      ))}
    </Box>
  );
}
