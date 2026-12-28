/**
 * The way back from a form or a view to the page it belongs to: an arrow and that page's name, on a line of its own
 * right under the page's title. `back-link`: a printed sheet of QR codes leaves it out (`admin/qr-sheet.tsx`).
 */
import ArrowBackOutlined from '@mui/icons-material/ArrowBackOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { ReactNode } from 'react';
import { Link } from 'react-router';

export function BackLink(props: { to: string; state?: unknown; children: ReactNode }) {
  return (
    <Box className="back-link" sx={{ mb: 1 }}>
      <Button
        component={Link}
        to={props.to}
        state={props.state}
        variant="text"
        size="small"
        startIcon={<ArrowBackOutlined />}
        // The arrow begins where the title does; a long name takes a second line rather than widen a phone's page.
        sx={{ ml: -1, whiteSpace: 'normal', textAlign: 'start', overflowWrap: 'anywhere' }}
      >
        {props.children}
      </Button>
    </Box>
  );
}
