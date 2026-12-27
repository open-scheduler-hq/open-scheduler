/**
 * What a line of a list is about, over whichever page of the organization lists it: a booking (`?booking=<id>`), a
 * series (`?series=<id>`), an item, a room or a person (`?resource=<id>`). Drawn once, beside the page. A list links to
 * them with `useBookingDialog().link(id)` or `useResourceLink()`, and reads itself again when something was changed
 * there (`useBookingChanged`). A booking's stand over a resource's, which are there again when they close.
 */

import { InDialog } from '../reads/details';
import { useBookingDialog, useResourceDialog, useSeriesDialog } from '../routing/dialog-address';
import { BookingDetails } from './booking';
import { ResourceDetails, ResourceInDialog } from './resource';
import { SeriesDetails } from './series';

export function DetailsOver({ organization }: { organization: string }) {
  const { value: resource, close: closeResource } = useResourceDialog();
  const { value: booking, close: closeBooking } = useBookingDialog();
  const { value: series, close: closeSeries } = useSeriesDialog();
  return (
    <>
      {resource && (
        <ResourceDetails
          key={`resource ${resource}`}
          id={resource}
          organization={organization}
          frame={(shown) => <ResourceInDialog {...shown} address={['resource', resource]} onClose={closeResource} />}
        />
      )}
      {booking && (
        <BookingDetails
          key={`booking ${booking}`}
          id={booking}
          organization={organization}
          frame={(details) => <InDialog {...details} address={['booking', booking]} onClose={closeBooking} />}
        />
      )}
      {!booking && series && (
        <SeriesDetails
          key={`series ${series}`}
          id={series}
          organization={organization}
          frame={(details) => <InDialog {...details} address={['series', series]} onClose={closeSeries} />}
        />
      )}
    </>
  );
}
