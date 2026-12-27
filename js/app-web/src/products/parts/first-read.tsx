/**
 * What a form's dialog needs to be read before it can open. Most of these reads are done at once, so nothing shows until
 * then; where one fails, the dialog says why, with "Try again", and stays while it is read again.
 */
import { useRef } from 'react';
import type { ApiState } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { FormDialog } from '../../ui/form-dialog';

export function FirstRead(props: { title: string; read: ApiState<unknown>; onClose(): void }) {
  const { t } = useI18n();
  const failed = useRef(false);
  if (props.read.problem) failed.current = true;
  if (!failed.current) return null;
  return (
    <FormDialog
      title={props.title}
      submit={t('app.save')}
      onClose={props.onClose}
      onSubmit={async () => undefined}
      reading={props.read}
    >
      {null}
    </FormDialog>
  );
}
