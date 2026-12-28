import { styled } from '@mui/material/styles';
import { Fragment } from 'react';

/**
 * A place to break at, for the eye alone: a `<wbr>` puts a space into the name a screen reader reads, and a character in
 * the text would be copied with it.
 */
const Break = styled('span')({ display: 'inline', '&::before': { content: `'\\200B'` } });

/**
 * The text cut where it may break: after the slashes of an address, those of "https://" too, since a host alone may
 * fill a phone's line. A slash between words is no place to break.
 */
function piecesOf(text: string): string[] {
  const pieces = [''];
  text.split(/([a-z][a-z0-9+.-]*:\/\/\S+)/i).forEach((part, index) => {
    // Every second part is an address; what stands around it breaks at its spaces.
    const [first = '', ...rest] = index % 2 === 1 ? (part.match(/[^/]+\/*/g) ?? []) : [part];
    pieces.push((pieces.pop() ?? '') + first, ...rest);
  });
  return pieces;
}

/**
 * A text that may be or hold a long address: where that doesn't fit in a line, it breaks after a slash rather than
 * inside a word.
 */
export function Breakable(props: { children: string }) {
  return piecesOf(props.children).map((piece, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text, in their order
    <Fragment key={index}>
      {index > 0 && <Break aria-hidden="true" />}
      {piece}
    </Fragment>
  ));
}
