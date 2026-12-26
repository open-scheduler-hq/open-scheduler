/**
 * What the Catalogue's views share (M10 spec §6.3): their addresses, what the view before said it did, and a view's
 * top, the way back over its title.
 */
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { useLocation } from 'react-router';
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

/** What the view before this one said it did (a deletion), passed along as the navigation's state. */
export function useSaid(): string | null {
  const state: unknown = useLocation().state;
  return state && typeof state === 'object' && 'said' in state && typeof state.said === 'string' ? state.said : null;
}

/** The way back, over a view. */
export const BackTo = BackLink;

/** The way back and what the view is about, above sections that have the page's second headings. */
export function ViewLead(props: { title: string; back: string; to: string }) {
  return (
    <Box sx={{ mb: 3 }}>
      <BackTo to={props.to}>{props.back}</BackTo>
      <Typography sx={{ fontSize: '1.25rem', lineHeight: 1.4, fontWeight: 600, overflowWrap: 'anywhere' }}>
        {props.title}
      </Typography>
    </Box>
  );
}

/** The way back and the view's heading right after it, which a printed sheet of QR codes leaves out too. */
export function ViewHead(props: { title: string; back: string; to: string; id?: string }) {
  return (
    <>
      <BackTo to={props.to}>{props.back}</BackTo>
      <Typography variant="h2" id={props.id} sx={{ mb: 2, overflowWrap: 'anywhere' }}>
        {props.title}
      </Typography>
    </>
  );
}
