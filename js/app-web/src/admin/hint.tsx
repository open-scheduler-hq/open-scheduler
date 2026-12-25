import Typography from '@mui/material/Typography';
import type { ReactNode } from 'react';

/** What there is to know, said beside the fields in the page's quiet voice. */
export function Hint(props: { children: ReactNode }) {
  return (
    <Typography
      variant="body2"
      sx={{ maxWidth: '44rem', color: 'text.secondary', whiteSpace: 'normal', overflowWrap: 'anywhere' }}
    >
      {props.children}
    </Typography>
  );
}
