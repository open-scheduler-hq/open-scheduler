/**
 * In a product's timeline's place while nobody is in People: what will be here, and the two ways to add people for who
 * may; everyone else reads who does it. Until the shell knows which of the two the reader is, it waits. It follows the
 * workspace, so the timeline is there once someone is added.
 */
import UploadFileOutlined from '@mui/icons-material/UploadFileOutlined';
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';
import { useShell } from '../products/shell-data';
import { useChanges } from '../reads/live';
import { Actions } from '../ui/actions';
import { AddButton } from '../ui/add-button';
import { Empty } from '../ui/empty';
import { Loaded } from '../ui/loaded';
import { canWritePeople } from './directory';

const Centred = styled(Actions)({ justifyContent: 'center' });

export function NobodyYet(props: {
  organization: string;
  workspace: string;
  /** For who may add people. */
  text: string;
  /** For everyone else. */
  otherwise: string;
  /** Someone may be there now: read again. */
  reload(): void;
}) {
  const { t } = useI18n();
  const shell = useShell();
  const may = canWritePeople(shell?.directory ?? null);
  useChanges(props.workspace, true, props.reload);
  const people = `/o/${encodeURIComponent(props.organization)}/people`;
  return (
    <Loaded loading={!may && shell?.settled === false} problem={null} reload={props.reload}>
      <Empty
        title={t('app.people.nobody')}
        text={may ? props.text : props.otherwise}
        action={
          may && (
            <Centred>
              <AddButton to={`${people}/new`}>{t('app.people.add')}</AddButton>
              <Button component={Link} to={`${people}/import`} startIcon={<UploadFileOutlined />}>
                {t('app.people.importCsv')}
              </Button>
            </Centred>
          )
        }
      />
    </Loaded>
  );
}
