/**
 * "Request leave", or "Record leave" for who may for others, in a person's details: Leave's form for them, over
 * whatever page those stand. What the form needs is read when it's pressed.
 */
import EventAvailableOutlined from '@mui/icons-material/EventAvailableOutlined';
import Button from '@mui/material/Button';
import { useState } from 'react';
import { useI18n } from '../../i18n/provider';
import type { BookButtonProps } from '../own-buttons';
import { FirstRead } from '../parts/first-read';
import { useLeave } from './data';
import { RequestDialog, savedText } from './request';

export function LeaveBookButton(props: BookButtonProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const label = t(props.bookOthers ? 'app.leave.home.record' : 'app.leave.home.request');
  return (
    <>
      <Button
        variant="contained"
        color="primary"
        startIcon={<EventAvailableOutlined />}
        onClick={() => {
          props.onBooked(null);
          setOpen(true);
        }}
      >
        {label}
      </Button>
      {open && <Asking {...props} label={label} onClose={() => setOpen(false)} />}
    </>
  );
}

function Asking(props: BookButtonProps & { label: string; onClose(): void }) {
  const { t } = useI18n();
  const { workspace, onClose } = props;
  const leave = useLeave(workspace);
  const { data } = leave;
  if (!data) return <FirstRead title={props.label} read={leave} onClose={onClose} />;
  return (
    <RequestDialog
      organization={props.organization}
      workspace={workspace}
      data={data}
      initial={{ personId: props.resource.id }}
      onClose={onClose}
      onSaved={(booking, person) => {
        onClose();
        props.onBooked(savedText(t, booking, person, data.own));
      }}
    />
  );
}
