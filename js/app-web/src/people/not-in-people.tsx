/** Said to an account that is nobody in People, in a product's words; who runs People gets the way there. */
import Button from '@mui/material/Button';
import { Link } from 'react-router';
import { Notice } from '../ui/notice';
import { canWritePeople, useDirectory } from './directory';

export function NotInPeople(props: { organization: string; text: string; link: string }) {
  const mayLink = canWritePeople(useDirectory());
  return (
    <Notice
      kind="info"
      action={
        mayLink && (
          <Button
            component={Link}
            to={`/o/${encodeURIComponent(props.organization)}/people`}
            size="small"
            variant="text"
            color="inherit"
          >
            {props.link}
          </Button>
        )
      }
    >
      {props.text}
    </Notice>
  );
}
