/** What the Catalogue's and Settings' views share (M10 spec §6.3): their addresses, and the way back. */
import { BackLink } from '../../ui/back-link';
import { productBase } from '../addresses';

/** The Catalogue's address with `query` (`?item=…`), at the organization's Equipment. */
export function catalogueHref(organization: string, query = ''): string {
  return `${productBase(organization, 'products.equipment')}/catalogue${query}`;
}

/** Another page of Equipment's (`settings`) with `query`. */
export function equipmentHref(organization: string, page: string, query = ''): string {
  return `${productBase(organization, 'products.equipment')}/${page}${query}`;
}

/** The way back, under the view's name, which is the page's title. */
export const BackTo = BackLink;
