/**
 * A booking's or a series' details over whichever page of the organization lists it: `?booking=<id>`, `?series=<id>`.
 * Drawn once, beside the page. A list links to them with `useBookingDialog().link(id)`, and reads itself again when
 * something was changed there (`useBookingChanged`).
 */

import { InDialog } from '../reads/details';
import { useBookingDialog, useSeriesDialog } from '../routing/dialog-address';
import { BookingDetails } from './booking';
import { SeriesDetails } from './series';

export function DetailsOver(props: { organization: string }) {
  const booking = useBookingDialog();
  const series = useSeriesDialog();
  if (booking.value) {
    return (
      <BookingDetails
        key={booking.value}
        id={booking.value}
        organization={props.organization}
        frame={(details) => <InDialog {...details} onClose={booking.close} />}
      />
    );
  }
  if (series.value) {
    return (
      <SeriesDetails
        key={series.value}
        id={series.value}
        organization={props.organization}
        frame={(details) => <InDialog {...details} onClose={series.close} />}
      />
    );
  }
  return null;
}
