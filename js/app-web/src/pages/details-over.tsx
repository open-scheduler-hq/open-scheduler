/**
 * What a line of a list is about, over whichever page of the organization lists it: a booking (`?booking=<id>`), a
 * series (`?series=<id>`), an item, a room or a person (`?resource=<id>`). Drawn once, beside the page. A list links to
 * them with `useBookingDialog().link(id)` or `useResourceLink()`, and reads itself again when something was changed
 * there (`useBookingChanged`). A booking's stand over a resource's, which are there again when they close.
 *
 * What draws them is a script that comes by itself (pages.ts), as a rule before anybody presses a line. Pressed sooner,
 * the dialog stands at once, with grey lines, and says so when it can't come.
 */
import { type ReactNode, useState } from 'react';
import { useI18n } from '../i18n/provider';
import { InDialog } from '../reads/details';
import { useBookingDialog, useResourceDialog, useSeriesDialog } from '../routing/dialog-address';
import type { OwnAddress } from '../routing/hold-back';
import { PartNotLoaded } from '../routing/on-demand';
import { useArea } from '../routing/use-area';
import { DetailsDialog } from '../ui/details-dialog';
import { Loaded } from '../ui/loaded';
import { PAGES } from './pages';

type Drawn = NonNullable<ReturnType<typeof PAGES.here>>;

export function DetailsOver({ organization }: { organization: string }) {
  const { t } = useI18n();
  const { value: resource, close: closeResource } = useResourceDialog();
  const { value: booking, close: closeBooking } = useBookingDialog();
  const { value: series, close: closeSeries } = useSeriesDialog();
  return (
    <>
      {resource && (
        <OnceHere
          key={`resource ${resource}`}
          title={t('app.resource.title')}
          maxWidth="md"
          address={['resource', resource]}
          onClose={closeResource}
        >
          {({ ResourceDetails, ResourceInDialog }, dialog) => (
            <ResourceDetails
              id={resource}
              organization={organization}
              frame={(shown) => <ResourceInDialog {...shown} {...dialog} />}
            />
          )}
        </OnceHere>
      )}
      {booking && (
        <OnceHere
          key={`booking ${booking}`}
          title={t('app.booking.title')}
          address={['booking', booking]}
          onClose={closeBooking}
        >
          {({ BookingDetails }, dialog) => (
            <BookingDetails
              id={booking}
              organization={organization}
              frame={(details) => <InDialog {...details} {...dialog} />}
            />
          )}
        </OnceHere>
      )}
      {!booking && series && (
        <OnceHere
          key={`series ${series}`}
          title={t('app.series.title')}
          address={['series', series]}
          onClose={closeSeries}
        >
          {({ SeriesDetails }, dialog) => (
            <SeriesDetails
              id={series}
              organization={organization}
              frame={(details) => <InDialog {...details} {...dialog} />}
            />
          )}
        </OnceHere>
      )}
    </>
  );
}

/** `children`'s dialog; until its script is here, one with the same title in its place. */
function OnceHere(props: {
  title: string;
  maxWidth?: 'md';
  address: OwnAddress;
  onClose(): void;
  children(drawn: Drawn, dialog: { address: OwnAddress; onClose(): void; inPlace: boolean }): ReactNode;
}) {
  const { title, maxWidth, address, onClose } = props;
  const { here, failed, retry } = useArea(PAGES);
  const [inPlace] = useState(here === null);
  if (here) return props.children(here, { address, onClose, inPlace });
  return (
    <DetailsDialog title={title} address={address} onClose={onClose} {...(maxWidth ? { maxWidth } : {})}>
      {failed ? (
        <PartNotLoaded onRetry={retry} />
      ) : (
        <Loaded loading problem={null} reload={retry}>
          {null}
        </Loaded>
      )}
    </DetailsDialog>
  );
}
