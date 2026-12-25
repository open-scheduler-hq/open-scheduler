/** Said to an account that is nobody in People: it has no leave of its own; who runs People gets the way there. */
import Button from '@mui/material/Button';
import { Link } from 'react-router';
import { useI18n } from '../../i18n/provider';
import { canWritePeople, useDirectory } from '../../people/directory';
import { Notice } from '../../ui/notice';

export function NotInPeople(props: { organization: string }) {
  const { t } = useI18n();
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
            {t('app.leave.home.openPeople')}
          </Button>
        )
      }
    >
      {t('app.leave.home.notInPeople')}
    </Notice>
  );
}
