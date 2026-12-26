/**
 * "Booked: Tripod." with a link to the booking, or that it waits for an approval, or what else the page did with it
 * (`said`); of a series how many times and which were left out, with a link to its page. It takes the focus as it
 * comes.
 */
import Box from '@mui/material/Box';
import MuiLink from '@mui/material/Link';
import type { Booking } from '@open-scheduler/core';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { useI18n } from '../../i18n/provider';
import { Notice } from '../../ui/notice';
import type { SeriesMade } from './book';
import { bookingHref } from './desk-rows';

export function Booked(props: {
  organization: string;
  booking: Booking;
  name: string;
  said?: string;
  /** The series that was made, `booking` its first. */
  series?: SeriesMade | undefined;
}) {
  const { t } = useI18n();
  const { booking, series, name } = props;
  const waits = booking.status === 'requested';
  const made = series
    ? t(waits ? 'app.equipment.repeat.requested' : 'app.equipment.repeat.booked', { count: series.times, name })
    : t(waits ? 'app.equipment.find.requested' : 'app.equipment.find.booked', { name });
  const page = series
    ? `/o/${encodeURIComponent(props.organization)}/series/${encodeURIComponent(series.id)}`
    : bookingHref(props.organization, booking.id);
  const text = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another booking made is said anew.
  useEffect(() => {
    text.current?.focus();
  }, [booking]);
  return (
    <Notice kind="success" role="status" tabIndex={-1} ref={text}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 2 }}>
        {props.said ?? made}{' '}
        <MuiLink component={Link} to={page}>
          {t(series ? 'app.equipment.repeat.open' : 'app.equipment.find.open')}
        </MuiLink>
      </Box>
      {series?.left && <div>{t('app.equipment.repeat.left', { dates: series.left })}</div>}
    </Notice>
  );
}
