/**
 * The two frames for what a booking or a series is: a page of its own, where the links in emails lead, and a dialog over
 * the page that lists it (`pages/details-over.tsx`). What is in them is the same.
 */
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import { styled } from '@mui/material/styles';
import type { Problem } from '@open-scheduler/core';
import type { ReactNode } from 'react';
import { StatusLine } from '../admin/status-line';
import { NotFound } from '../pages/not-found';
import type { OwnAddress } from '../routing/hold-back';
import { JoinedActions } from '../ui/actions';
import { DetailsDialog } from '../ui/details-dialog';
import { Empty } from '../ui/empty';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import type { BookingTitle } from './title';

export interface Details {
  title: BookingTitle;
  /** What was just done with it. */
  note: string | null;
  read: { loading: boolean; problem: Problem | null; reload(): void };
  /** Why there is nothing to show: the person may not see it, or there is no such thing. */
  none: { why: 'private' | 'gone'; text: string } | null;
  /** Null until it is read. */
  shown: { facts: ReactNode; actions: ReactNode; history?: (heading: 'h2' | 'h3') => ReactNode } | null;
}

/** How its answer to a read says that there is nothing to show; null for any other. */
export function noneOf(problem: Problem | null, texts: { private: string; gone: string }): Details['none'] {
  if (problem?.status === 403) return { why: 'private', text: texts.private };
  if (problem?.status === 404) return { why: 'gone', text: texts.gone };
  return null;
}

/** What it is and what may be done with it; the history stands beside it where the window has the room. */
const DetailsCard = styled(Card)({ display: 'grid', gap: 18, maxWidth: '46rem', padding: 20 });

const Beside = styled('div')(({ theme }) => ({
  display: 'grid',
  gap: 24,
  alignItems: 'start',
  [theme.breakpoints.up('lg')]: { gridTemplateColumns: 'minmax(0, 46rem) minmax(0, 1fr)' },
}));

export function OnPage({ title, note, read, none, shown }: Details) {
  if (none?.why === 'gone') return <NotFound />;
  if (none) {
    return (
      <Page {...title}>
        <Empty title={none.text} />
      </Page>
    );
  }
  return (
    <Page {...title}>
      <StatusLine>{note}</StatusLine>
      <Loaded {...read}>
        {shown && (
          <Beside>
            <DetailsCard>
              {shown.facts}
              <JoinedActions>{shown.actions}</JoinedActions>
            </DetailsCard>
            {shown.history?.('h2')}
          </Beside>
        )}
      </Loaded>
    </Page>
  );
}

export function InDialog(props: Details & { address: OwnAddress; onClose(): void; inPlace: boolean }) {
  const { title, note, read, none, shown, address, onClose, inPlace } = props;
  // Buttons only for what is there to be read, as on the page.
  const ready = !none && !read.loading && !read.problem;
  return (
    <DetailsDialog
      title={title.title}
      address={address}
      onClose={onClose}
      foot={ready && shown?.actions}
      inPlace={inPlace}
    >
      <StatusLine>{note}</StatusLine>
      {none ? (
        <p>{none.text}</p>
      ) : (
        <Loaded {...read}>
          {shown && (
            <Box sx={{ display: 'grid', gap: 2.5 }}>
              {shown.facts}
              {shown.history?.('h3')}
            </Box>
          )}
        </Loaded>
      )}
    </DetailsDialog>
  );
}
