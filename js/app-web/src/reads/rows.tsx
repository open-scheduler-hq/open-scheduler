/**
 * A list of bookings or requests: one frame, a line for each, a hairline between two. A line has its title, what
 * stands under it, a chip with its state and its actions at the right, which wrap under the title on a phone.
 */
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import MuiLink from '@mui/material/Link';
import { styled } from '@mui/material/styles';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';

export const Rows = styled('ul')(({ theme }) => {
  const { palette } = theme.vars ?? theme;
  return {
    margin: 0,
    padding: 0,
    listStyle: 'none',
    border: `1px solid ${palette.divider}`,
    borderRadius: 10,
    backgroundColor: palette.background.paper,
    '& > li': {
      display: 'flex',
      flexFlow: 'row wrap',
      alignItems: 'center',
      gap: '8px 16px',
      padding: '12px 16px',
      border: 0,
      borderRadius: 0,
      background: 'none',
    },
    '& > li + li': { borderTop: `1px solid ${palette.divider}` },
  };
});

/** What a line of a list (`Rows`) is about; its actions stand beside it, at the right. */
export const EntryText = styled('div')({ flex: '1 1 16rem', minWidth: 0, display: 'grid', gap: 2 });

/** What takes a line's whole width: the form that edits it, or why it was refused. */
export const Wide = styled('div')({ flexBasis: '100%', minWidth: 0, marginTop: 8 });

/** A line's title over what it is about; beside it stand the chip and the actions. */
export function RowText(props: { title: string; to: string; children?: ReactNode }) {
  return (
    <Box sx={{ flex: '1 1 14rem', minWidth: 0 }}>
      <MuiLink
        component={Link}
        to={props.to}
        variant="subtitle1"
        sx={{ color: 'text.primary', fontWeight: 600, overflowWrap: 'anywhere' }}
      >
        {props.title}
      </MuiLink>
      <Box
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          columnGap: 1.5,
          typography: 'body2',
          color: 'text.secondary',
          overflowWrap: 'anywhere',
        }}
      >
        {props.children}
      </Box>
    </Box>
  );
}

const TONES = { requested: 'warning', confirmed: 'success', declined: 'error' } as const;

function toneOf(status: string): (typeof TONES)[keyof typeof TONES] | null {
  return status in TONES ? TONES[status as keyof typeof TONES] : null;
}

/** A booking's status, in its colour on a tint of it: readable in light and dark. */
export function StatusChip(props: { status: string }) {
  const { t } = useI18n();
  const tone = toneOf(props.status);
  return (
    <Chip
      size="small"
      label={t(`app.status.${props.status}`)}
      sx={(theme) => {
        const { palette } = theme.vars ?? theme;
        return tone
          ? {
              backgroundColor: `color-mix(in srgb, ${palette[tone].main} 14%, transparent)`,
              color: `color-mix(in srgb, ${palette[tone].main} 65%, ${palette.text.primary})`,
            }
          : {};
      }}
    />
  );
}
