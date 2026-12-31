/**
 * Parts of a page beside each other where the page has room for them, and else under each other, always in the order
 * they are read in, which Tab and a screen reader keep. By the room they have, not the window's: the side bar may be
 * folded.
 */
import { styled } from '@mui/material/styles';

/** Lists that belong together (the items and their categories, this week and the next), each with room for its lines. */
export const Beside = styled('div')({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(40rem, 100%), 1fr))',
  alignItems: 'start',
  gap: '40px 32px',
  '& > *': { minWidth: 0 },
});

/** Short forms, each a part of the page (`Part`): as wide as a form is, as many beside each other as fit. */
export const FormsBeside = styled('div')({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(min(18rem, 100%), 27rem))',
  alignItems: 'start',
  gap: '32px 48px',
  '& > *': { minWidth: 0 },
  '& > section': { marginTop: 0 },
});
