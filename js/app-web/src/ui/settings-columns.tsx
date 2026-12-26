/**
 * A product's settings side by side where there is room: two columns on a laptop, three on a wide screen, and under
 * each other where it is narrower. The parts keep their order in the page, so Tab and a screen reader go through a
 * column after the other. Forms are as wide as their column, which keeps their lines short.
 */
import { styled } from '@mui/material/styles';
import type { ReactNode } from 'react';

/** Where the settings have room for two columns, and for three. */
export const TWO = '@container settings (min-width: 60rem)';
export const THREE = '@container settings (min-width: 105rem)';

const Room = styled('div')({ container: 'settings / inline-size' });

/** Columns that end where a laptop's page does; on a wide screen no wider than their lines are read well. */
export const COLUMN = 'minmax(0, 36rem)';
export const COLUMN_GAP = '32px';

const Grid = styled('div')({
  '& > *': { minWidth: 0 },
  [TWO]: {
    display: 'grid',
    gridTemplateColumns: `repeat(2, ${COLUMN})`,
    // What a tall part leaves over goes to the last row, not between two parts of a column.
    gridTemplateRows: 'auto 1fr',
    columnGap: COLUMN_GAP,
    alignItems: 'start',
    '& form': { maxWidth: 'none' },
  },
  [THREE]: { gridTemplateColumns: `repeat(3, ${COLUMN})` },
});

export function SettingsColumns(props: { children: ReactNode }) {
  return (
    <Room>
      <Grid>{props.children}</Grid>
    </Room>
  );
}

/** Two halves of one form, beside each other where the settings have two columns. */
export const Halves = styled('div')({
  display: 'grid',
  gap: 18,
  '& > *': { minWidth: 0 },
  [TWO]: { gridTemplateColumns: `repeat(2, ${COLUMN})`, columnGap: COLUMN_GAP, alignItems: 'start' },
});

/** A part at the start: the whole first column of two, however many parts the second has. */
export const First = styled('div')({ [TWO]: { gridRow: 'span 2' } });

/** A part over two columns, and all their rows once there is a third. */
export const Across = styled('div')({ [TWO]: { gridColumn: 'span 2' }, [THREE]: { gridRow: 'span 2' } });

/** A part at the end: the whole second column of two, the third of three. */
export const Last = styled('div')({ [TWO]: { gridArea: '1 / 2 / span 2' }, [THREE]: { gridArea: '1 / 3 / span 2' } });
