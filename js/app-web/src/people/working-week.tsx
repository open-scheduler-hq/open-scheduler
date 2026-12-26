/**
 * A person's working week (M10 spec §4.1): their own, or their location's. A people manager changes it in a dialog;
 * anyone else reads the person's own week where the server sends it. Where Planning is added, everyone reads the hours a
 * day it counts for the person, which follow their week (M10 spec §7.2).
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { Fragment, useState } from 'react';
import { baseFirst, DAYS, dayName, hoursOut, WeekEditor, weeksOf } from '../admin/week-editor';
import { unwrap } from '../api/problems';
import type { Person, WeekPatternIn } from '../api/types';
import { useI18n } from '../i18n/provider';
import { Facts } from '../reads/describe';
import { useClients } from '../session/session';
import { CheckboxField } from '../ui/field';
import { FormDialog } from '../ui/form-dialog';
import { Part } from './parts';

export function WorkingWeek(props: { person: Person; manage: boolean; onSaved(person: Person): void }) {
  const { t } = useI18n();
  const { person, manage } = props;
  const [editing, setEditing] = useState(false);
  const own = person.weeks ?? [];
  const hours = person.hours_per_day ?? null;
  if (!manage && own.length === 0 && hours === null) return null;
  return (
    <Part>
      <Typography variant="h2" sx={{ mb: 1 }}>
        {t('app.people.week')}
      </Typography>
      {hours !== null && (
        <Typography sx={{ mb: 1, color: 'text.secondary' }}>{t('app.people.hoursPerDay', { hours })}</Typography>
      )}
      {own.length > 0 ? <Weeks weeks={own} /> : manage && <Typography>{t('app.people.locationWeek')}</Typography>}
      {manage && (
        <Button sx={{ mt: 1.5 }} onClick={() => setEditing(true)}>
          {t('app.people.changeWeek')}
        </Button>
      )}
      {editing && <WeekDialog person={person} onSaved={props.onSaved} onClose={() => setEditing(false)} />}
    </Part>
  );
}

/** The days with their hours; a week that begins later under the day it does. */
function Weeks(props: { weeks: readonly WeekPatternIn[] }) {
  const { t, tag } = useI18n();
  const days = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeZone: 'UTC' });
  return (
    <Box sx={{ display: 'grid', gap: 1.5 }}>
      {baseFirst(props.weeks).map((week, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a week's place is its key.
        <Fragment key={index}>
          {week.from && (
            <Typography variant="subtitle1" component="p">
              {t('app.people.weekFrom', { from: days.format(new Date(`${week.from}T00:00:00Z`)) })}
            </Typography>
          )}
          <Facts>
            {DAYS.filter((day) => (week.days?.[day] ?? []).length > 0).map((day) => (
              <Fragment key={day}>
                <dt>{dayName(tag, DAYS.indexOf(day))}</dt>
                <dd>{(week.days?.[day] ?? []).map((each) => `${each.start}–${hoursOut(each.end)}`).join(', ')}</dd>
              </Fragment>
            ))}
          </Facts>
        </Fragment>
      ))}
    </Box>
  );
}

function WeekDialog(props: { person: Person; onSaved(person: Person): void; onClose(): void }) {
  const { t } = useI18n();
  const { products } = useClients();
  const { person } = props;
  const own = person.weeks ?? [];
  // What the box shows first: it isn't told again, since it is the box that says so from then on.
  const [atFirst] = useState(own.length === 0);
  const [fromLocation, setFromLocation] = useState(atFirst);
  const save = async (data: FormData) => {
    const weeks: WeekPatternIn[] = fromLocation ? [] : weeksOf(data, 'weeks');
    props.onSaved(
      await unwrap(
        products.PUT('/v1/plugins/products/people/{person_id}/weeks', {
          params: { path: { person_id: person.id } },
          body: { weeks },
        }),
      ),
    );
  };
  return (
    <FormDialog
      title={t('app.people.weekOf', { name: person.name })}
      submit={t('app.people.save')}
      onSubmit={save}
      onClose={props.onClose}
    >
      <CheckboxField
        name="location_week"
        label={t('app.people.locationWeek')}
        defaultChecked={atFirst}
        onChange={setFromLocation}
      />
      {!fromLocation && <WeekEditor name="weeks" defaultValue={own} />}
    </FormDialog>
  );
}
