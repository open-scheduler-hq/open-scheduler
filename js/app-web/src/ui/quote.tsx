/** What a person wrote, inside what the app says: a comment on a booking. It keeps its lines. */
import { styled } from '@mui/material/styles';

export const Quote = styled('span')({
  display: 'block',
  width: 'fit-content',
  maxWidth: '100%',
  margin: '4px 0', // a `blockquote`, where it can be one, brings its own
  padding: '6px 12px',
  borderRadius: 8,
  backgroundColor: 'var(--mui-palette-action-hover)', // seen on a card and on the page, light and dark
  overflowWrap: 'anywhere',
  whiteSpace: 'pre-line',
});
