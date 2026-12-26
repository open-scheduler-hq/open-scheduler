/**
 * A location's form (M10 spec §4.1): its name; its country and region, for public holidays; its time zone; its working
 * week; its extra days off. A new one starts with the office week (Monday to Friday, 09:00–17:00); an edit sends only
 * what changed.
 */
import Button from '@mui/material/Button';
import { useState } from 'react';
import { ExceptionsEditor, exceptionsOf, normalExceptions } from '../admin/exceptions-editor';
import { TimeZoneField } from '../admin/time-zone';
import { normalWeeks, OFFICE_WEEK, WeekEditor, weeksOf } from '../admin/week-editor';
import type { LocationIn, LocationOut, LocationPatch } from '../api/types';
import { useI18n } from '../i18n/provider';
import { zoneOfCountry } from '../pages/place-defaults';
import { CountryRegionFields } from '../ui/country-region';
import { Field } from '../ui/field';
import { Form } from '../ui/form';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The location the form describes. */
function locationIn(data: FormData): LocationIn {
  const text = (name: string) => String(data.get(name) ?? '').trim();
  return {
    name: text('name'),
    country: text('country') || null,
    region: text('country') ? text('region') || null : null,
    time_zone: text('time_zone'),
    weeks: weeksOf(data, 'weeks'),
    days_off: exceptionsOf(data),
  };
}

/** What differs between `before` and `after`. */
export function locationChanges(before: LocationOut, after: LocationIn): LocationPatch {
  const patch: LocationPatch = {};
  if (after.name !== before.name) patch.name = after.name;
  if (after.country !== before.country) patch.country = after.country ?? null;
  if (after.region !== before.region) patch.region = after.region ?? null;
  if (after.time_zone !== before.time_zone) patch.time_zone = after.time_zone;
  if (!same(normalWeeks(after.weeks ?? []), normalWeeks(before.weeks))) patch.weeks = after.weeks ?? [];
  if (!same(normalExceptions(after.days_off ?? []), normalExceptions(before.days_off))) {
    patch.days_off = after.days_off ?? [];
  }
  return patch;
}

export function LocationForm(props: {
  label: string;
  submit: string;
  location?: LocationOut;
  /** A new location's time zone. */
  zone: string;
  onSubmit(location: LocationIn): Promise<void>;
  onCancel(): void;
}) {
  const { t } = useI18n();
  const { location } = props;
  // A new location's zone follows its country until it is chosen itself.
  const [zone, setZone] = useState(location?.time_zone ?? props.zone);
  const [chosen, setChosen] = useState(location !== undefined);
  return (
    <Form
      label={props.label}
      submit={props.submit}
      onSubmit={(data) => props.onSubmit(locationIn(data))}
      actions={<Button onClick={props.onCancel}>{t('app.locations.cancel')}</Button>}
    >
      <Field name="name" label={t('app.locations.name')} defaultValue={location?.name ?? ''} required maxLength={200} />
      <CountryRegionFields
        country={location?.country ?? null}
        region={location?.region ?? null}
        nameCountry="country"
        nameRegion="region"
        guess={!location}
        onCountry={(code) => {
          if (!chosen) setZone(zoneOfCountry(code) ?? props.zone);
        }}
      />
      <TimeZoneField
        key={zone}
        name="time_zone"
        label={t('app.start.timeZone')}
        defaultValue={zone}
        onChange={() => setChosen(true)}
      />
      <WeekEditor name="weeks" defaultValue={location?.weeks ?? [OFFICE_WEEK]} />
      <ExceptionsEditor words="app.locations" defaultValue={location?.days_off ?? []} />
    </Form>
  );
}
