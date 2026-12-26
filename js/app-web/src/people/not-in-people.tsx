/**
 * Said to an account that is nobody in People, in a product's words. Who may add people adds themself from here, and
 * comes back to this page; or, on the list already, links their account there. Everyone else reads who does it. Until
 * the shell knows which of the two the reader is, nothing is said.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { Link, useLocation } from 'react-router';
import { useI18n } from '../i18n/provider';
import { useShell } from '../products/shell-data';
import { Notice } from '../ui/notice';
import { canWritePeople } from './directory';
import { addYourself } from './yourself';

export function NotInPeople(props: { organization: string; text: string }) {
  const { t } = useI18n();
  const shell = useShell();
  const here = useLocation();
  const may = canWritePeople(shell?.directory ?? null);
  if (!may && shell?.settled === false) return null;
  const button = { component: Link, size: 'small', variant: 'text', color: 'inherit' } as const;
  return (
    <Notice
      kind="info"
      action={
        may && (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 0.5 }}>
            <Button {...button} {...addYourself(props.organization, here)}>
              {t('app.people.me.add')}
            </Button>
            <Button {...button} to={`/o/${encodeURIComponent(props.organization)}/people`}>
              {t('app.people.me.open')}
            </Button>
          </Box>
        )
      }
    >
      {props.text} {t(may ? 'app.people.me.may' : 'app.people.me.others')}
    </Notice>
  );
}
