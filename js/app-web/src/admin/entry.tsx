/** What a cell of an admin list holds when it is more than a word: a name with its tags, or several lines. */
import { styled } from '@mui/material/styles';
import { Fragment } from 'react';

/**
 * A name and what there is to say of it beside it ("You", "Disabled"), which wraps under it where it's narrow. With a
 * heading as the name: `as="div"`.
 */
export const Named = styled('span')({ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px' });

const Address = styled('span')({
  display: 'inline-block',
  minWidth: '11rem',
  overflowWrap: 'anywhere',
  hyphens: 'manual',
});

/** An email address in a list: room for a usual one, and a long one breaks before its @ or a dot. */
export function Email(props: { children: string }) {
  return (
    <Address>
      {props.children.split(/(?=[@.])/).map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one address, in their order
        <Fragment key={index}>
          {index > 0 && <wbr />}
          {part}
        </Fragment>
      ))}
    </Address>
  );
}

/** Several things of one cell (an invitation's roles, a provider's domains), each on a line of its own. */
export const Lines = styled('ul')({ margin: 0, padding: 0, listStyle: 'none', '& > li + li': { marginTop: 2 } });
