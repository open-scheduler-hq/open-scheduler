/**
 * "New allocation" in the details of a person or an open role: Planning's form for them, over whatever page those
 * stand. The plan and its people are read when it's pressed.
 */
import EventAvailableOutlined from '@mui/icons-material/EventAvailableOutlined';
import Button from '@mui/material/Button';
import { useState } from 'react';
import { stillThere } from '../../admin/zoned';
import { useI18n } from '../../i18n/provider';
import type { BookButtonProps } from '../own-buttons';
import { FirstRead } from '../parts/first-read';
import { AllocateDialog } from './allocate';
import { type PlanningData, usePlanning, usePlanPeople } from './data';

const ROLE_TYPE = 'products.planning.role';

/** Whether they can still be planned: a person until their last day, an open role until it is closed. */
export const plannable = ({ resource, type, zone }: BookButtonProps): boolean =>
  type === ROLE_TYPE ? !resource.active_until : stillThere(resource.active_until, zone);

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
  return <Allocating {...props} data={plan.data} reload={plan.reload} />;
}

function Allocating(props: Opened & { data: PlanningData; reload(): void }) {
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
      reload={props.reload}
      onDone={(said) => {
        onClose();
        props.onBooked(said);
      }}
      onClose={onClose}
    />
  );
}
