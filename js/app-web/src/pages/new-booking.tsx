/**
 * A workspace's booking form in a dialog, with the balances of the one resource it books beside it when the workspace
 * has quotas: "New booking" on its page, and "Book" in a resource's details, over whatever page they stand.
 */
import EventAvailableOutlined from '@mui/icons-material/EventAvailableOutlined';
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import type { Problem } from '@open-scheduler/core';
import type { OsBookingForm } from '@open-scheduler/elements';
import { Balances, BookingForm } from '@open-scheduler/react';
import { type ComponentProps, type ReactNode, useCallback, useRef, useState } from 'react';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Dialog, DialogBody, DialogFoot } from '../ui/dialog';
import { useLeaving } from '../ui/leaving';
import { useWorkspaceBalances } from './workspace-balances';

export const API_BASE = '/api';

type Refused = CustomEvent<{ problem: Problem; message: string }>;
type Draft = NonNullable<ComponentProps<typeof BookingForm>['draft']>;

/**
 * The booking form, with the balances of the one resource it books beside it: under it on a phone, and gone, with its
 * place, where there is nothing the reader may see (an `<os-balances>` hides itself then).
 */
export const BookingDialogBody = styled('div')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: 16,
  '& > .booking-balances[hidden]': { display: 'none' },
  [theme.breakpoints.up('sm')]: {
    '&:has(> .booking-balances:not([hidden]))': {
      gridTemplateColumns: 'minmax(0, 2fr) minmax(14rem, 1fr)',
      alignItems: 'start',
    },
  },
}));

export function NewBookingDialog(props: {
  workspace: string;
  /** The zone its times are in; the workspace's by default. */
  zone: string | undefined;
  /** Whether the workspace has quotas, so that balances are worth showing. */
  quotas: boolean;
  /** The resources picked at first. */
  resources?: readonly string[];
  /** What the form holds at first, instead. */
  draft?: Draft | undefined;
  /** What stands above the form. */
  children?: ReactNode;
  /** Closed by Escape, its button or the browser's Back; asked about first when something was entered. */
  onDismiss(): void;
  /** Closed by the form itself, with what was made: for a series, whether any of its bookings waits. */
  onDone(made?: { status: string }): void;
  onRefused(event: Refused): void;
}) {
  const { t, tag } = useI18n();
  const { connection } = useClients();
  const { workspace, resources } = props;
  const [picked, setPicked] = useState<readonly string[]>([]);
  const booked = props.quotas && picked.length === 1 ? (picked[0] ?? null) : null;
  const getHeaders = useCallback(() => connection.headers(), [connection]);
  const form = useRef<OsBookingForm>(null);
  const body = useRef<HTMLDivElement>(null);
  const discarded = useRef(false);
  const { asked, leave, stay, withdraw, buttons } = useLeaving({
    holds: () => !discarded.current && form.current?.edited === true,
    waits: () => form.current?.saving === true,
    onDiscard: () => {
      discarded.current = true;
    },
    onClose: props.onDismiss,
    body,
  });
  return (
    <Dialog
      title={t('app.workspace.newBooking')}
      parts
      onClose={(how) => (asked && how === 'escape' ? stay() : leave(props.onDismiss))}
      maxWidth={booked ? 'md' : 'sm'}
      narrowWith=".booking-balances[hidden]"
    >
      <DialogBody foot={asked}>
        {props.children}
        {/* Back in the form, the reader has answered. */}
        <BookingDialogBody ref={body} onFocusCapture={() => asked && withdraw()}>
          <BookingForm
            ref={form}
            workspace={workspace}
            apiBase={API_BASE}
            locale={tag}
            timeZone={props.zone}
            theme="auto"
            getHeaders={getHeaders}
            {...(resources ? { resources: [...resources] } : {})}
            {...(props.draft ? { draft: props.draft } : {})}
            onClose={() => leave(() => props.onDone())}
            onBookingSaved={(event) => props.onDone(event.detail.booking)}
            onSeriesSaved={({ detail }) => {
              const made = 'bookings' in detail.series ? detail.series.bookings : [];
              props.onDone({ status: made.some(({ status }) => status === 'requested') ? 'requested' : 'confirmed' });
            }}
            onDraftChange={(event) => setPicked(event.detail.resources)}
            onError={props.onRefused}
          />
          {booked && (
            <Balances
              key={booked}
              workspace={workspace}
              resource={booked}
              apiBase={API_BASE}
              locale={tag}
              theme="auto"
              getHeaders={getHeaders}
              className="booking-balances"
            />
          )}
        </BookingDialogBody>
      </DialogBody>
      {/* The form's own buttons are in it. */}
      {asked && <DialogFoot>{buttons(null)}</DialogFoot>}
    </Dialog>
  );
}

/** "Book" in a resource's details: the form of the workspace called `name`, with the resource picked. */
export function BookIn(props: {
  workspace: string;
  name: string;
  resource: string;
  onBooked(said: string | null): void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        aria-label={t('app.resource.bookIn', { workspace: props.name })}
        variant="contained"
        color="primary"
        startIcon={<EventAvailableOutlined />}
        onClick={() => {
          props.onBooked(null);
          setOpen(true);
        }}
      >
        {t('app.resource.book')}
      </Button>
      {open && <Booking {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function Booking(props: { workspace: string; resource: string; onBooked(said: string): void; onClose(): void }) {
  const { t, translator } = useI18n();
  const { connection } = useClients();
  const { quotas } = useWorkspaceBalances(props.workspace);
  // The form says itself what it was refused; the session's end, and the like, are the app's.
  const refused = (event: Refused) => {
    const { problem } = event.detail;
    void connection.answered(problem.status, problem);
  };
  return (
    <NewBookingDialog
      workspace={props.workspace}
      zone={translator.timeZone}
      quotas={quotas}
      resources={[props.resource]}
      onDismiss={props.onClose}
      onDone={(made) => {
        props.onClose();
        if (made === undefined) return;
        props.onBooked(t(made.status === 'requested' ? 'app.resource.requested' : 'app.resource.booked'));
      }}
      onRefused={refused}
    />
  );
}
