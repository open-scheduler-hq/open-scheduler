/**
 * What the Catalogue's views share (M10 spec §6.3): their addresses, what the view before said it did, and a view's
 * top, the way back over its title.
 */
import ArrowBackOutlined from '@mui/icons-material/ArrowBackOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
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

/** The way back, over a view. `back-link`: a printed sheet of QR codes leaves it out (`admin/qr-sheet.tsx`). */
export function BackTo(props: { to: string; children: ReactNode }) {
  return (
    <Box className="back-link" sx={{ mb: 0.5 }}>
      <Button
        component={Link}
        to={props.to}
        variant="text"
        size="small"
        startIcon={<ArrowBackOutlined />}
        sx={{ ml: -1 }}
      >
        {props.children}
      </Button>
    </Box>
  );
}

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
