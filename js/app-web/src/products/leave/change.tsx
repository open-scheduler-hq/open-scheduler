/**
 * "Change" on a leave's own page: it opens Leave's form with that leave in it. What the form needs is read when it's
 * pressed: most who open the page only read it.
 */
import Button from '@mui/material/Button';
import type { Booking } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { useI18n } from '../../i18n/provider';
import { FormDialog } from '../../ui/form-dialog';
import type { ChangeButtonProps } from '../words';
import { useLeave } from './data';
import { ChangeDialog, changedText } from './request';

export function LeaveChangeButton(props: ChangeButtonProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>{t('app.leave.change.button')}</Button>
      {open && <Changing {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function Changing(props: ChangeButtonProps & { onClose(): void }) {
  const { t } = useI18n();
  const { booking, onClose } = props;
  const leave = useLeave(booking.workspace_id);
  // The leave as it was when the form opened: a change made meanwhile is found by its version.
  const [opened] = useState(booking);
  // Once that failed, a dialog says so, and stays while it is read again.
  const failed = useRef(false);
  if (leave.problem) failed.current = true;
  if (!leave.data) {
    return failed.current ? (
      <FormDialog
        title={t('app.leave.change.title')}
        submit={t('app.leave.change.submit')}
        onClose={onClose}
        onSubmit={async () => undefined}
        reading={leave}
      >
        {null}
      </FormDialog>
    ) : null;
  }
  return (
    <ChangeDialog
      organization={props.organization}
      workspace={opened.workspace_id}
      data={leave.data}
      booking={opened}
      onClose={onClose}
      onChanged={(changed: Booking) => {
        onClose();
        props.onChanged(changed, changedText(t, opened, changed));
      }}
      onStale={() => {
        onClose();
        props.onStale();
      }}
    />
  );
}
