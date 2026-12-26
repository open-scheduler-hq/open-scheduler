/**
 * "Booked: Tripod." with a link to the booking, or that it waits for an approval, or what else the page did with it
 * (`said`); it takes the focus as it comes.
 */
import Box from '@mui/material/Box';
import MuiLink from '@mui/material/Link';
import type { Booking } from '@open-scheduler/core';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { useI18n } from '../../i18n/provider';
import { Notice } from '../../ui/notice';
import { bookingHref } from './desk-rows';

export function Booked(props: { organization: string; booking: Booking; name: string; said?: string }) {
  const { t } = useI18n();
  const { booking } = props;
  const text = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another booking made is said anew.
  useEffect(() => {
    text.current?.focus();
  }, [booking]);
  return (
    <Notice kind="success" role="status" tabIndex={-1} ref={text}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 2 }}>
        {props.said ??
          t(booking.status === 'requested' ? 'app.equipment.find.requested' : 'app.equipment.find.booked', {
            name: props.name,
          })}{' '}
        <MuiLink component={Link} to={bookingHref(props.organization, booking.id)}>
          {t('app.equipment.find.open')}
        </MuiLink>
      </Box>
    </Notice>
  );
}
