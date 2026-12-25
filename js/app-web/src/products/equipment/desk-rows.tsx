/**
 * What Today at the desk and an item's page draw alike for desk staff (M10 spec §6.3): a list with its heading, open or
 * folded, a loan's line in it (its items, whom it is for, when), and the bookings an item out of service is in the way
 * of, each a link to the booking, where the desk cancels.
 */
import Box from '@mui/material/Box';
import MuiLink from '@mui/material/Link';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Booking } from '@open-scheduler/core';
import { type ReactNode, useId } from 'react';
import { Link } from 'react-router';
import { useI18n } from '../../i18n/provider';
import { Rows, RowText } from '../../reads/rows';
import { formatWhen } from '../../ui/when';

export const bookingHref = (organization: string, booking: string) =>
  `/o/${encodeURIComponent(organization)}/bookings/${encodeURIComponent(booking)}`;

/** The part of a page that is one list; `level`: 2 on the desk's page, 3 under an item's "At the desk". */
export function DeskList(props: {
  title: string;
  /** What it says when it is empty. */
  none: string;
  level: 2 | 3;
  children: ReactNode[];
}) {
  const id = useId();
  return (
    <Box component="section" aria-labelledby={id} sx={{ mb: props.level === 2 ? 4 : 3 }}>
      <Typography
        variant={props.level === 2 ? 'h2' : 'h3'}
        component={props.level === 2 ? 'h2' : 'h3'}
        id={id}
        sx={{ mb: props.level === 2 ? 1.5 : 1 }}
      >
        {props.title}
      </Typography>
      <Listed titleId={id} none={props.none}>
        {props.children}
      </Listed>
    </Box>
  );
}

const Fold = styled('details')({
  '& > summary': { width: 'fit-content', paddingBlock: 6, cursor: 'pointer', borderRadius: 6 },
  '& > summary > h2': { display: 'inline' },
  '&[open] > summary': { marginBottom: 6 },
});

/** A list folded at first: its heading, with the count, opens it. */
export function FoldedList(props: { title: string; none: string; children: ReactNode[] }) {
  const id = useId();
  return (
    <Box component="section" aria-labelledby={id} sx={{ mb: 4 }}>
      <Fold>
        <summary>
          <Typography variant="h2" id={id}>
            {props.title}
          </Typography>
        </summary>
        <Listed titleId={id} none={props.none}>
          {props.children}
        </Listed>
      </Fold>
    </Box>
  );
}

function Listed(props: { titleId: string; none: string; children: ReactNode[] }) {
  if (props.children.length === 0) return <Typography sx={{ color: 'text.secondary' }}>{props.none}</Typography>;
  return <Rows aria-labelledby={props.titleId}>{props.children}</Rows>;
}

/** A line's words in one column, after its picture if it has one; the line's button stands beside them. */
export function LineWords(props: { tile?: ReactNode; children: ReactNode }) {
  return (
    <Box
      sx={{
        display: 'flex',
        flex: '1 1 16rem',
        alignSelf: 'flex-start',
        alignItems: 'flex-start',
        gap: 1.5,
        minWidth: 0,
      }}
    >
      {props.tile}
      <Box sx={{ display: 'grid', flex: 1, gap: 1, minWidth: 0 }}>{props.children}</Box>
    </Box>
  );
}

/** A loan: what of, for whom and when, `late` in red, since the desk has to act; `children`: Return or Check out. */
export function LoanLine(props: {
  organization: string;
  booking: Booking;
  title: string;
  person: string;
  when: string;
  late?: boolean;
  tile?: ReactNode;
  /** Said under it: an item of it is out of service then. */
  note?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <li>
      <LineWords tile={props.tile}>
        <RowText title={props.title} to={bookingHref(props.organization, props.booking.id)}>
          <span>{t('app.equipment.desk.for', { name: props.person })}</span>
          <Box component="span" sx={props.late ? { color: 'error.main', fontWeight: 600 } : {}}>
            {props.when}
          </Box>
        </RowText>
        {props.note}
      </LineWords>
      {props.children}
    </li>
  );
}

/** The bookings that can't take place as booked while an item is out of service; `more`: how many aren't listed. */
export function InTheWay(props: { organization: string; zone: string; overlapping: readonly Booking[]; more: number }) {
  const { t, tag } = useI18n();
  const id = useId();
  return (
    <Box sx={{ typography: 'body2' }}>
      <Typography variant="body2" id={id} sx={{ fontWeight: 600 }}>
        {t('app.equipment.desk.inTheWay')}
      </Typography>
      <Box component="ul" aria-labelledby={id} sx={{ m: 0, pl: 2.5 }}>
        {props.overlapping.map((other) => (
          <li key={other.id}>
            <MuiLink
              component={Link}
              to={bookingHref(props.organization, other.id)}
              // A finger's way to a line of a list: the lines keep a distance instead of growing.
              sx={{ display: 'inline-block', py: { xs: 1, sm: 0.25 } }}
            >
              {formatWhen(other.start, other.end, tag, props.zone)}
            </MuiLink>
            {other.status === 'requested' && ` (${t('app.equipment.desk.waiting')})`}
          </li>
        ))}
      </Box>
      {props.more > 0 && <Typography variant="body2">{t('app.equipment.desk.more', { count: props.more })}</Typography>}
    </Box>
  );
}
