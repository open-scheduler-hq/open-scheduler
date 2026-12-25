/** Where a page before signing in leads besides its button: the links under it, each a line of its own. */
import MuiLink from '@mui/material/Link';
import { styled } from '@mui/material/styles';
import { Link } from 'react-router';
import { CONTROL_TOUCH, TOUCH } from '../theme/theme';

const List = styled('ul')({
  display: 'grid',
  gap: 6,
  margin: 0,
  padding: 0,
  listStyle: 'none',
  // Two fingers' heights, one under the other: no room between them.
  [TOUCH]: { gap: 0, '& a': { display: 'inline-flex', alignItems: 'center', minHeight: CONTROL_TOUCH } },
});

export function PageLinks(props: { links: readonly { to: string; text: string }[] }) {
  return (
    <List>
      {props.links.map((link) => (
        <li key={link.to}>
          <MuiLink component={Link} to={link.to} underline="always">
            {link.text}
          </MuiLink>
        </li>
      ))}
    </List>
  );
}
