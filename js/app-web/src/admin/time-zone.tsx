/**
 * A time zone select: the zones `Intl` knows, with `UTC`; the browser's zone by default; an
 * empty first choice when the zone can be inherited; a saved zone `Intl` doesn't list kept as it is, never replaced.
 */
import { browserZone } from '@open-scheduler/core';
import { SelectField } from '../ui/field';

/** The zones this browser knows, `UTC` among them. */
export function timeZones(): string[] {
  const listed = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return listed.includes('UTC') ? [...listed] : ['UTC', ...listed];
}

export function TimeZoneField(props: {
  name: string;
  label: string;
  /** The saved zone; null or empty: none (inherited, when `inherit` says how). */
  defaultValue?: string | null;
  /** The empty first choice's label: the zone may be left to a parent. */
  inherit?: string;
  hint?: string;
  disabled?: boolean;
  onChange?(zone: string): void;
}) {
  const zones = timeZones();
  const chosen = props.defaultValue || (props.inherit === undefined ? browserZone() : '');
  const options = [
    ...(props.inherit === undefined ? [] : [{ value: '', label: props.inherit }]),
    ...(chosen && !zones.includes(chosen) ? [{ value: chosen, label: chosen }] : []),
    ...zones.map((zone) => ({ value: zone, label: zone.replaceAll('_', ' ') })),
  ];
  return (
    <SelectField
      name={props.name}
      label={props.label}
      hint={props.hint}
      options={options}
      defaultValue={chosen}
      disabled={props.disabled}
      onChange={props.onChange}
    />
  );
}
