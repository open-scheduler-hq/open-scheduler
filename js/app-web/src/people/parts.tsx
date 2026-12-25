/** What the pages of People are made of alike: a part under the page's main thing, and plain lines in a message. */
import { styled } from '@mui/material/styles';

/** A part of a page after what it is mainly about. */
export const Part = styled('section')({ marginTop: 32 });

/** Sentences under each other, each with a dot. */
export const Lines = styled('ul')({
  display: 'grid',
  gap: 2,
  margin: '4px 0 0',
  paddingInlineStart: 20,
  overflowWrap: 'anywhere',
});

/** Lines under each other without a dot. */
export const Plain = styled('ul')({ display: 'grid', gap: 4, margin: 0, padding: 0, listStyle: 'none' });
