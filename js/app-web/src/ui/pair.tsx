import { styled } from '@mui/material/styles';

/** Fields side by side while they fit, under each other in a narrow window. */
export const Pair = styled('div')({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(9rem, 100%), 1fr))',
  alignItems: 'start',
  gap: '18px 12px',
});
