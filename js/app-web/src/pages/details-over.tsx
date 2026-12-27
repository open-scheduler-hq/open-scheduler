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
  const [resource, booking, series] = [useResourceDialog(), useBookingDialog(), useSeriesDialog()];
  return (
    <>
      {resource.value && (
        <ResourceDetails
          key={`resource ${resource.value}`}
          id={resource.value}
          organization={organization}
          frame={(shown) => <ResourceInDialog {...shown} onClose={resource.close} />}
        />
      )}
      {booking.value && (
        <BookingDetails
          key={`booking ${booking.value}`}
          id={booking.value}
          organization={organization}
          frame={(details) => <InDialog {...details} onClose={booking.close} />}
        />
      )}
      {!booking.value && series.value && (
        <SeriesDetails
          key={`series ${series.value}`}
          id={series.value}
          organization={organization}
          frame={(details) => <InDialog {...details} onClose={series.close} />}
        />
      )}
    </>
  );
}
