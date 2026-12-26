/**
 * A secret or a link made just now, over the page's list: wide enough to read most of it, with room below. The page
 * holds it, not the dialog that made it, so closing that takes nothing away; it stays until the page is left. After a
 * dialog the focus goes to it by `focusRow(SECRET)` (ui/focus-row.ts).
 */
import { styled } from '@mui/material/styles';
import type { ComponentProps } from 'react';
import { ShownOnce } from '../ui/shown-once';

/** Its key among the page's rows. */
export const SECRET = 'new-secret';

const Over = styled('div')({ maxWidth: '44rem', marginBottom: 16 });

export function NewSecret(props: ComponentProps<typeof ShownOnce>) {
  return (
    <Over data-row={SECRET}>
      <ShownOnce {...props} />
    </Over>
  );
}
