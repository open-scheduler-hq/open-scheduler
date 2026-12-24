/** Where a list would be when there is nothing in it: what isn't there, why, and the button for the next step. */
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { ReactNode } from 'react';

export function Empty(props: { title: string; text?: string; action?: ReactNode }) {
  return (
    <Box
      sx={{
        display: 'grid',
        justifyItems: 'center',
        gap: 0.75,
        px: 3,
        py: { xs: 4, sm: 6 },
        textAlign: 'center',
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: '10px',
      }}
    >
      <Typography variant="subtitle1" component="p">
        {props.title}
      </Typography>
      {props.text && (
        <Typography component="p" sx={{ color: 'text.secondary', maxWidth: '32rem' }}>
          {props.text}
        </Typography>
      )}
      {props.action && <Box sx={{ mt: 1.25 }}>{props.action}</Box>}
    </Box>
  );
}
