import type { SxProps, Theme } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { ReactNode } from 'react';

/** What there is to know, beside the fields or over a list, in the page's quiet voice. */
export function Hint(props: {
  /** For one that speaks only when there is something to say: it's in the page from the start, empty. */
  role?: 'status';
  sx?: SxProps<Theme>;
  children: ReactNode;
}) {
  const { sx = [] } = props;
  return (
    <Typography
      variant="body2"
      role={props.role}
      sx={[
        { maxWidth: '44rem', color: 'text.secondary', whiteSpace: 'normal', overflowWrap: 'anywhere' },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      {props.children}
    </Typography>
  );
}
