import { styled } from '@mui/material/styles';

/** The lists over a page's content that narrow what it shows. */
export const Filters = styled('div')(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  // A list with a hint under it stands beside one without.
  alignItems: 'flex-start',
  gap: 12,
  marginBottom: 16,
  '& > .field': { flex: '0 1 14rem', minWidth: 'min(9rem, 100%)' },
  [theme.breakpoints.down('sm')]: { '& > .field': { flexGrow: 1 } },
}));
