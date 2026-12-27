/**
 * The link to what an item, a room or a person is: its details over the page the reader is on (`?resource=<id>`,
 * `pages/details-over.tsx`). Its own page (`/r/<id>`) is for links from outside: printed QR codes.
 */
import type { MouseEvent } from 'react';
import { useLocation } from 'react-router';
import { useBookingDialog, useResourceDialog, useSeriesDialog } from '../routing/dialog-address';

export function resourceLink(organization: string, resource: string): string {
  return `/o/${encodeURIComponent(organization)}/r/${encodeURIComponent(resource)}`;
}

export function useResourceLink(organization: string) {
  const { pathname } = useLocation();
  const details = useResourceDialog();
  const [booking, series] = [useBookingDialog(), useSeriesDialog()];
  const over = [booking, series].find((each) => each.value !== null);
  return (resource: string) => {
    const link = details.link(resource);
    const own = resourceLink(organization, resource);
    const here = pathname === own;
    if (!here && (details.value !== resource || !over)) return link;
    if (!over) return { to: own };
    // The booking's details stand over it already: they only close.
    const onClick = (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      over.close();
    };
    return here ? { to: own, onClick } : { ...link, onClick };
  };
}
