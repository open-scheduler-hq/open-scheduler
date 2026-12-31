/**
 * A list of bookings or requests: one frame, a line for each, a hairline between two. A line has its title, what
 * stands under it, a chip with its state and its actions at the right, which wrap under the title on a phone. A frame
 * with room for it has two lines beside each other, or three: the eye finds a title's actions, and more shows at once.
 */
import Box from '@mui/material/Box';
import MuiLink from '@mui/material/Link';
import { styled } from '@mui/material/styles';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';
import { Tag } from '../ui/tag';

export const Rows = styled('ul')(({ theme }) => {
  const { palette } = theme.vars ?? theme;
  return {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(40rem, 100%), 1fr))',
    rowGap: 1,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    overflow: 'clip', // the hairlines of the first ones, over and beside them
    border: `1px solid ${palette.divider}`,
    borderRadius: 10,
    backgroundColor: palette.background.paper,
    '& > li': {
      display: 'flex',
      flexFlow: 'row wrap',
      alignItems: 'center',
      gap: '8px 16px',
      minWidth: 0,
      margin: '-1px 0 0 -1px',
      padding: '12px 16px',
      border: `0 solid ${palette.divider}`,
      borderWidth: '1px 0 0 1px',
      borderRadius: 0,
      background: 'none',
    },
  };
});

/** What a line of a list (`Rows`) is about; its actions stand beside it, at the right. */
export const EntryText = styled('div')({ flex: '1 1 16rem', minWidth: 0, display: 'grid', gap: 2 });

/** What takes a line's whole width: the form that edits it, or why it was refused. */
export const Wide = styled('div')({ flexBasis: '100%', minWidth: 0, marginTop: 8 });

/** A line's title over what it is about; beside it stand the chip and the actions. */
export function RowText(props: {
  title: string;
  /** What it leads to: an address, or a dialog over this page (`useBookingDialog().link(id)`). */
  link: { to: string; state?: unknown };
  children?: ReactNode;
}) {
  return (
    <Box sx={{ flex: '1 1 14rem', minWidth: 0 }}>
      <MuiLink
        component={Link}
        {...props.link}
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

/** A booking's status, as a `Tag` in its colour; a loan that is back says that instead of "Confirmed". */
export function StatusChip(props: { status: string; returned?: boolean }) {
  const { t } = useI18n();
  if (props.returned && props.status === 'confirmed') return <Tag>{t('app.status.returned')}</Tag>;
  const tone = toneOf(props.status);
  return <Tag {...(tone ? { tone } : {})}>{t(`app.status.${props.status}`)}</Tag>;
}
