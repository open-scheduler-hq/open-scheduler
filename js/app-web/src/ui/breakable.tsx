import { styled } from '@mui/material/styles';
import { Fragment } from 'react';

/**
 * A place to break at, for the eye alone: a `<wbr>` puts a space into the name a screen reader reads, and a character in
 * the text would be copied with it.
 */
const Break = styled('span')({ display: 'inline', '&::before': { content: `'\\200B'` } });

/**
 * A text that may be or hold a long address: where it doesn't fit in a line, it breaks after a slash rather than inside
 * a word.
 */
export function Breakable(props: { children: string }) {
  const pieces = props.children.match(/[^/]+\/*|\/+/g) ?? [];
  return pieces.map((piece, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text, in their order
    <Fragment key={index}>
      {index > 0 && <Break aria-hidden="true" />}
      {piece}
    </Fragment>
  ));
}
