/** A line of a settings list: what it is, a chip beside it, small facts under it; its actions follow at the right. */
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { ReactNode } from 'react';
import { MONO } from '../ui/shown-once';

export function SettingText(props: { title: string; chip?: ReactNode; children?: ReactNode }) {
  return (
    <Box sx={{ flex: '1 1 14rem', minWidth: 0 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2px 8px' }}>
        <Typography component="strong" variant="subtitle1" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          {props.title}
        </Typography>
        {props.chip}
      </Box>
      <Box
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          columnGap: 2,
          typography: 'body2',
          color: 'text.secondary',
          overflowWrap: 'anywhere',
          '& > *': { minWidth: 0 },
          '& code': { fontFamily: MONO, fontSize: '0.75rem' },
        }}
      >
        {props.children}
      </Box>
    </Box>
  );
}
