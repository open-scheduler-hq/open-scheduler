/** What a booking or a series is, in one block: the type, the person, the resources, when, the workspace, the fields. */
import MuiLink from '@mui/material/Link';
import { styled } from '@mui/material/styles';
import type { Booking, Series } from '@open-scheduler/core';
import { Fragment } from 'react';
import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';
import { dayIn, When } from '../ui/when';
import { personOf, type Visitor } from '../visitors/people';
import type { Names } from './names';
import { useResourceLink } from './resource-link';
import { ruleInWords } from './rule';

/** The workspace's page at the day of `start`. */
export function workspaceLink(organization: string, workspace: string, start: string, zone: string): string {
  const query = new URLSearchParams({ view: 'timeline', date: dayIn(start, zone) });
  return `/o/${encodeURIComponent(organization)}/w/${encodeURIComponent(workspace)}?${query}`;
}

/** A resource's page: its permalink, which its QR code holds. */

/** The fields with a label, as `Label: value`. */
function fieldLines(item: Booking | Series, names: Names): string[] {
  const type = names.bookingType(item.booking_type_id);
  const defs = (type?.field_defs ?? []) as { key: string; label?: string | null }[];
  const lines: string[] = [];
  for (const def of defs) {
    const value = (item.fields as Record<string, unknown>)[def.key];
    if (value === undefined || value === null || value === '') continue;
    lines.push(`${def.label || def.key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`);
  }
  return lines;
}

/** Each fact's name at the left, muted, and the fact beside it; a long name wraps, so both fit a phone. */
export const Facts = styled('dl')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: 'fit-content(40%) minmax(0, 1fr)',
  gap: '6px 20px',
  margin: 0,
  '& > dt': { color: (theme.vars ?? theme).palette.text.secondary },
  // A note's lines stay apart.
  '& > dd': { gridColumn: 2, margin: 0, overflowWrap: 'anywhere', whiteSpace: 'pre-line' },
}));

export function Described(props: {
  item: Booking | Series;
  names: Names;
  organization: string;
  /** Leaves out whom it's booked for, where the resource is the person it's about (Leave's). */
  personless?: boolean;
  /** Who it's for, when they came through a booking link and the reader is given their name. */
  visitor?: Visitor | undefined;
}) {
  const { t, translator, zone } = useI18n();
  const { item, names, organization } = props;
  const linkTo = useResourceLink(organization);
  // For nobody's account, it is for no one here: whoever entered it is in its history.
  const person = props.personless ? null : personOf(t, item.booked_for, names.user(item.booked_for), props.visitor);
  const resources = item.resources.map((allocation) => ({
    id: allocation.resource_id,
    name: names.resource(allocation.resource_id) ?? t('app.names.unknown'),
  }));
  const workspace = names.workspace(item.workspace_id) ?? t('app.names.unknown');
  const details = [...fieldLines(item, names), ...(item.description ? [item.description] : [])];
  return (
    <Facts>
      {person && (
        <>
          <dt>{t('app.booking.for')}</dt>
          <dd>{person}</dd>
        </>
      )}
      <dt>{t('app.booking.type')}</dt>
      <dd>{names.bookingType(item.booking_type_id)?.name ?? t('app.names.unknown')}</dd>
      <dt>{t('app.booking.resources')}</dt>
      <dd>
        {resources.map((resource, index) => (
          <Fragment key={resource.id}>
            {index > 0 && ', '}
            <MuiLink component={Link} {...linkTo(resource.id)}>
              {resource.name}
            </MuiLink>
          </Fragment>
        ))}
      </dd>
      <dt>{t('app.booking.when')}</dt>
      <dd>
        <When start={item.start} end={item.end} days={names.days(item)} />
      </dd>
      {'rule' in item && (
        <>
          <dt>{t('app.booking.repeats')}</dt>
          <dd>{ruleInWords(item.rule, item.start, item.time_zone, translator)}</dd>
        </>
      )}
      <dt>{t('app.booking.workspace')}</dt>
      <dd>
        <MuiLink component={Link} to={workspaceLink(organization, item.workspace_id, item.start, zone)}>
          {workspace}
        </MuiLink>
      </dd>
      {details.length > 0 && <dt>{t('app.booking.details')}</dt>}
      {details.map((line) => (
        <dd key={line}>{line}</dd>
      ))}
    </Facts>
  );
}
