import { styled } from '@mui/material/styles';

/** The lists over a page's content that narrow what it shows; a button after them (its file) stands at the far end. */
export const Filters = styled('div')(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  // A list with a hint under it stands beside one without.
  alignItems: 'flex-start',
  gap: 12,
  marginBottom: 16,
  '& > .field': { flex: '0 1 14rem', minWidth: 'min(9rem, 100%)' },
  // Beside the lists themselves, under the line of their names.
  '& > button': { marginInlineStart: 'auto', marginTop: 'calc(0.8125rem * 1.45 + 6px)' },
  [theme.breakpoints.down('sm')]: {
    '& > .field': { flexGrow: 1 },
    '&:has(> button) > .field': { flexBasis: '100%' },
    '& > button': { marginInlineStart: 0, marginTop: 0 },
  },
}));
