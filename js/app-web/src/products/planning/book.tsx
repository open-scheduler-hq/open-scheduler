/**
 * "New allocation" in the details of a person or an open role: Planning's form for them, over whatever page those
 * stand. The plan and its people are read when it's pressed.
 */
import EventAvailableOutlined from '@mui/icons-material/EventAvailableOutlined';
import Button from '@mui/material/Button';
import { useState } from 'react';
import { useI18n } from '../../i18n/provider';
import { FirstRead } from '../parts/first-read';
import type { BookButtonProps } from '../words';
import { AllocateDialog } from './allocate';
import { type PlanningData, usePlanning, usePlanPeople } from './data';

export function PlanningBookButton(props: BookButtonProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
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
        {t('app.planning.allocate.title')}
      </Button>
      {open && <Planning {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

type Opened = BookButtonProps & { onClose(): void };

function Planning(props: Opened) {
  const { t } = useI18n();
  const plan = usePlanning(props.organization, props.workspace);
  if (!plan.data) return <FirstRead title={t('app.planning.allocate.title')} read={plan} onClose={props.onClose} />;
  return <Allocating {...props} data={plan.data} />;
}

function Allocating(props: Opened & { data: PlanningData }) {
  const { t } = useI18n();
  const { data, onClose } = props;
  const people = usePlanPeople(data);
  if (!people.data) return <FirstRead title={t('app.planning.allocate.title')} read={people} onClose={onClose} />;
  return (
    <AllocateDialog
      data={data}
      people={people.data}
      person={people.data.find((row) => row.id === props.resource.id)}
      start=""
      end=""
      onDone={(said) => {
        onClose();
        props.onBooked(said);
      }}
      onClose={onClose}
    />
  );
}
