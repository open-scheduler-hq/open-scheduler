/**
 * My leave (M10 spec §5.3), Leave's home page: the person's allowances, their coming and waiting leave, who is off
 * today, and the form to ask for more, filled in from a sentence when the organization's AI books. The list is of the
 * person in People (`resource_id`), so leave HR recorded for them is in it, and leave they recorded for others isn't.
 * What changes elsewhere (an approval) shows without a reload.
 */
import AddOutlined from '@mui/icons-material/AddOutlined';
import EventNoteOutlined from '@mui/icons-material/EventNoteOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import MuiLink from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { type Booking, type BookingAction, waitingFor, waitingText } from '@open-scheduler/core';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link } from 'react-router';
import { useFocusLater } from '../../admin/list';
import { StatusLine } from '../../admin/status-line';
import { dayStart } from '../../admin/zoned';
import { problemOf, unwrap } from '../../api/problems';
import type { AiProposeOut } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { BookIt, draftLine } from '../../pages/book-it';
import { dateIn } from '../../pages/workspace-today';
import { useBookingChanged } from '../../reads/booking-changed';
import { decideBooking, stale } from '../../reads/decide';
import { useChanges } from '../../reads/live';
import { readAll } from '../../reads/pages';
import { StatusChip } from '../../reads/rows';
import { useBookingDialog } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { TOUCH } from '../../theme/theme';
import { ConfirmButton } from '../../ui/confirm-button';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Page } from '../../ui/page';
import { type Bridge, readAllowances, readBridges, SHOWN } from './balances';
import { BalanceCard, BridgeCard, CardComing, Cards, howFar, NextCard } from './cards';
import { type LeaveData, type LeavePerson, sickType, useLeave } from './data';
import { type Days, daysOf } from './dates';
import { LeaveDays } from './days';
import { NotInPeople } from './not-in-people';
import { OffTodayCard, useOffToday } from './off-today';
import type { BuiltinPageProps } from './pages';
import { paletteOf, Quiet, tint, typeText } from './parts';
import { ChangeDialog, changedText, fitsForm, RequestDialog, type RequestInitial, savedText } from './request';
import { firstSickDay } from './sick-day';

/** The library's widest window. */
const AHEAD_DAYS = 400;

interface Mine {
  booking: Booking;
  allowed: readonly BookingAction[];
}

export function HomePage(props: BuiltinPageProps) {
  const { t, tag, zone } = useI18n();
  const { library, ai } = useClients();
  const leave = useLeave(props.workspace);
  const { data } = leave;
  const own = data?.own ?? null;
  const [asking, setAsking] = useState<RequestInitial | null>(null);
  /** The leave in the form that changes it, as it was when that opened. */
  const [changing, setChanging] = useState<Booking | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // Counts the times the allowances are read again: they are their own component's.
  const [round, setRound] = useState(0);
  const status = useRef<HTMLParagraphElement>(null);
  const aiStatus = useApi((signal) => unwrap(ai.GET('/v1/plugins/ai/status', { signal })), [ai]);
  const off = useOffToday(props.workspace, data?.zone ?? null);

  const mine = useApi(
    // Undefined until it's known whose: an empty list would say that nothing is planned.
    async (signal): Promise<Mine[] | undefined> => {
      if (!data || !own) return undefined;
      const from = dayStart(dateIn(data.zone), data.zone);
      const to = new Date(Date.parse(from) + AHEAD_DAYS * 86_400_000).toISOString();
      const allowed: Record<string, readonly BookingAction[]> = {};
      const items = await readAll(async (cursor) => {
        const page = await unwrap(
          library.GET('/v1/bookings', {
            params: {
              query: {
                workspace_id: props.workspace,
                resource_id: own.id,
                status: ['requested', 'confirmed'],
                from,
                to,
                include: 'allowed',
                ...(cursor ? { cursor } : {}),
              },
            },
            signal,
          }),
        );
        Object.assign(allowed, page.allowed);
        return page;
      });
      return items
        .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
        .map((booking) => ({ booking, allowed: allowed[booking.id] ?? [] }));
    },
    [library, props.workspace, data?.zone, own?.id],
  );

  // The list as it was when the person changed something themselves: it may still have what they just withdrew.
  const [outdated, setOutdated] = useState<readonly Mine[] | undefined>(undefined);
  // Not read, or not again since then: nothing is told of it. After a change elsewhere the last list stays.
  const unknown = mine.problem !== null && mine.data === outdated;

  const refresh = () => {
    mine.reload();
    setRound((value) => value + 1);
    off.read.reload();
  };
  useChanges(props.workspace, data !== undefined, refresh);
  const changed = () => {
    setOutdated(mine.data);
    refresh();
  };

  useBookingChanged(changed);

  const drafted = ({ draft, labels }: AiProposeOut) => {
    if (!data || !draft) return;
    const line = draftLine({ draft, labels }, t, tag, data.zone, zone);
    // Leave for others is HR's to record: an employee's draft is their own, whoever it names.
    const person = data.can.bookOthers ? draft.resources[0]?.resource_id : undefined;
    setAsking({
      typeId: draft.booking_type_id,
      ...(person ? { personId: person } : {}),
      days: daysOf(draft.start, draft.end, data.zone),
      ...(draft.description ? { note: draft.description } : {}),
      fields: draft.fields,
      intro: draft.rule ? t('app.leave.home.firstDatesOnly', { line }) : line,
    });
  };
  const saved = (booking: Booking, person: LeavePerson) => {
    setAsking(null);
    setNote(savedText(t, booking, person, own));
    changed();
  };
  const mayAsk = data !== undefined && (own !== null || data.can.bookOthers);
  const sick = data && mayAsk ? sickType(data.types) : null;
  /** The person's working days are being read, for the day the form opens with. */
  const [reading, setReading] = useState(false);
  const sickButton = useRef<HTMLButtonElement>(null);
  const reportSick = async (type: string) => {
    const { today } = off;
    let day = today;
    if (data && own && today) {
      setReading(true);
      day = await firstSickDay(library, own.id, today, data.zone);
      // The button is on again before the form opens. While it was off it lost the focus, which the form gives back to
      // what had it.
      flushSync(() => setReading(false));
      if (document.activeElement === document.body) sickButton.current?.focus();
      // Another form or a booking's details opened meanwhile: that is what the person is at now.
      if (document.querySelector('[role="dialog"]')) return;
    }
    setAsking({
      typeId: type,
      title: t('app.leave.home.reportSick'),
      ...(day ? { days: { first: day, last: day, firstPart: 'day' as const, lastPart: 'day' as const } } : {}),
    });
  };
  const askLabel = t(data?.can.bookOthers ? 'app.leave.home.record' : 'app.leave.home.request');

  return (
    <Page
      wide
      title={props.title}
      actions={
        mayAsk && (
          <>
            {sick && (
              <Button ref={sickButton} loading={reading} onClick={() => void reportSick(sick.id)}>
                {t('app.leave.home.reportSick')}
              </Button>
            )}
            <Button variant="contained" color="primary" startIcon={<AddOutlined />} onClick={() => setAsking({})}>
              {askLabel}
            </Button>
          </>
        )
      }
    >
      <StatusLine ref={status}>{note}</StatusLine>
      <Loaded loading={leave.loading && !data} problem={leave.problem} reload={leave.reload}>
        {data && (
          <Stack sx={{ gap: 2 }}>
            {!own && <NotInPeople organization={props.organization} />}
            {mayAsk && aiStatus.data?.booking === true && <BookIt workspace={props.workspace} onDraft={drafted} />}
            {own && (
              <MyCards
                workspace={props.workspace}
                data={data}
                person={own.id}
                page={`/o/${encodeURIComponent(props.organization)}/people/${encodeURIComponent(own.id)}`}
                today={off.today}
                mine={unknown ? undefined : mine.data}
                failed={unknown}
                round={round}
                onTake={(days) => setAsking({ days })}
              />
            )}
            <Beside>
              {own && (
                <Card component="section" aria-labelledby="leave-upcoming">
                  <Typography id="leave-upcoming" variant="h3" component="h2" sx={{ px: 2.5, pt: 2, pb: 1 }}>
                    {t('app.leave.home.upcoming')}
                  </Typography>
                  <Box sx={{ '& > .read-loading, & > .read-problem': { mx: 2.5, mb: 2 } }}>
                    {!unknown && (
                      <Loaded loading={false} problem={mine.problem} reload={mine.reload}>
                        {null}
                      </Loaded>
                    )}
                    <Loaded
                      loading={!mine.data && !mine.problem}
                      problem={unknown ? mine.problem : null}
                      reload={mine.reload}
                    >
                      <Upcoming
                        rows={mine.data ?? []}
                        data={data}
                        today={off.today}
                        ask={<Button onClick={() => setAsking({})}>{askLabel}</Button>}
                        onChange={setChanging}
                        onChanged={(text) => {
                          setNote(text);
                          changed();
                        }}
                        onLost={() => status.current?.focus()}
                      />
                    </Loaded>
                  </Box>
                </Card>
              )}
              <OffTodayCard
                off={off}
                data={data}
                calendar={`/o/${encodeURIComponent(props.organization)}/leave/calendar`}
              />
            </Beside>
            {asking && (
              <RequestDialog
                organization={props.organization}
                workspace={props.workspace}
                data={data}
                initial={asking}
                onClose={() => setAsking(null)}
                onSaved={saved}
              />
            )}
            {changing && (
              <ChangeDialog
                organization={props.organization}
                workspace={props.workspace}
                data={data}
                booking={changing}
                onClose={() => setChanging(null)}
                onChanged={(booking) => {
                  setChanging(null);
                  setNote(changedText(t, changing, booking));
                  changed();
                }}
                onStale={() => {
                  setChanging(null);
                  setNote(t('app.leave.home.changed'));
                  changed();
                }}
              />
            )}
          </Stack>
        )}
      </Loaded>
    </Page>
  );
}

/** The person's leave, with who is off today beside it where there is room. */
const Beside = styled('div')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: 16,
  alignItems: 'start',
  [theme.breakpoints.up('lg')]: {
    // As wide as one of four cards over it, so their edges stand under each other.
    '&:has(> :nth-of-type(2))': { gridTemplateColumns: 'minmax(0, 1fr) max(300px, (100% - 48px) / 4)' },
  },
}));

const none: readonly Bridge[] = [];

/** The cards over the lists: the allowances, the next time off, and days worth taking. */
function MyCards(props: {
  workspace: string;
  data: LeaveData;
  person: string;
  /** Their page in People. */
  page: string;
  today: string | null;
  /** The person's coming leave; undefined until it's read. */
  mine: readonly Mine[] | undefined;
  /** It couldn't be read, or not again after a change: the list says so, and no card tells of what may be gone. */
  failed: boolean;
  round: number;
  onTake(days: Days): void;
}) {
  const { t, tag } = useI18n();
  const { library } = useClients();
  const { workspace, data, person, today, mine } = props;
  const [all, setAll] = useState(false);
  const allowances = useApi(
    (signal) => readAllowances(library, data, person, all ? Number.POSITIVE_INFINITY : SHOWN, signal),
    [library, data, person, all, props.round],
  );
  const bridges = useApi(
    async (signal) => (today ? readBridges(library, workspace, person, today, tag, signal) : none),
    [library, workspace, person, today, tag],
  );
  const booked = mine?.map(({ booking }) => daysOf(booking.start, booking.end, data.zone));
  const [first, ...others] = booked
    ? (bridges.data ?? none).filter(
        ({ take }) => !take.some((day) => booked.some((days) => days.first <= day && day <= days.last)),
      )
    : none;
  return (
    <Box sx={{ mb: 1 }}>
      <Cards aria-label={t('ui.balances.title')}>
        {allowances.data
          ? allowances.data.shown.flatMap((cards) =>
              cards.map((card) => (
                <BalanceCard
                  key={`${card.quota.id} ${card.balance.subject} ${card.balance.period_start}`}
                  {...card}
                  // Their own page in People explains the allowances per person.
                  explained={data.quotas.some((quota) => quota.id === card.quota.id) ? props.page : undefined}
                />
              )),
            )
          : allowances.loading && <CardComing />}
        {mine && today ? (
          <NextCard
            booking={mine.find(({ booking }) => Date.parse(booking.end) > Date.now())?.booking}
            data={data}
            today={today}
          />
        ) : (
          !props.failed && <CardComing />
        )}
        {first && <BridgeCard bridges={[first, ...others]} onTake={props.onTake} />}
      </Cards>
      {allowances.problem && (
        <Box sx={{ mt: 2 }}>
          <Notice
            kind="error"
            action={
              <Button size="small" variant="text" color="inherit" onClick={allowances.reload}>
                {t('app.retry')}
              </Button>
            }
          >
            {t('ui.balances.failed')}
          </Notice>
        </Box>
      )}
      {allowances.data && (all || allowances.data.more) && (
        <Button size="small" variant="text" color="primary" sx={{ mt: 1 }} onClick={() => setAll(!all)}>
          {t(all ? 'ui.balances.show_fewer' : 'ui.balances.show_all')}
        </Button>
      )}
    </Box>
  );
}

/** "Jan 25" as a small tile in the leave type's colour, the month over the day. */
function DateTile(props: { start: string; zone: string; color: string | undefined }) {
  const { tag } = useI18n();
  const at = new Date(props.start);
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(tag, { ...options, timeZone: props.zone }).format(at);
  return (
    <Box
      aria-hidden="true"
      sx={(theme) => {
        const color = props.color ?? paletteOf(theme).text.secondary;
        return {
          width: 48,
          py: 0.75,
          borderRadius: 1,
          textAlign: 'center',
          bgcolor: tint(color, 13),
          color: typeText(color)(theme),
        };
      }}
    >
      <Box sx={{ typography: 'caption', fontWeight: 600, lineHeight: 1.2 }}>{part({ month: 'short' })}</Box>
      <Box sx={{ fontSize: 18, fontWeight: 650, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' }}>
        {part({ day: 'numeric' })}
      </Box>
    </Box>
  );
}

/** The rows share their columns, so the chips and the buttons stand under each other. */
const List = styled('ul')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: 'auto minmax(0, 1fr)',
  margin: 0,
  padding: 0,
  listStyle: 'none',
  // The status follows the text, however wide the window is; what is left over is before the button.
  [theme.breakpoints.up('md')]: { gridTemplateColumns: 'auto minmax(0, 30rem) minmax(max-content, 1fr) auto' },
}));

const Row = styled('li')(({ theme }) => ({
  position: 'relative',
  display: 'grid',
  gridColumn: '1 / -1',
  gridTemplateColumns: 'subgrid',
  alignItems: 'center',
  gap: '8px 16px',
  padding: '12px 20px',
  borderTop: `1px solid ${paletteOf(theme).divider}`,
  [theme.breakpoints.up('md')]: { columnGap: 24 },
}));

/**
 * What stands beside the date: columns of the list, or on a phone the text with its button beside it. A button too long
 * for that (a German one, or on a narrow phone) goes under the text instead of breaking the leave's name.
 */
const Entry = styled('div')(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px 16px',
  minWidth: 0,
  '& > :nth-of-type(1)': { flex: '1 1 7.25rem', minWidth: 0 },
  '& > :nth-of-type(2)': { order: 2, flexBasis: '100%' },
  '& > :nth-of-type(3)': { order: 1, maxWidth: '100%' },
  // Above the link, which has the whole row for a finger.
  '& > :nth-of-type(3) > *': { position: 'relative', zIndex: 1 },
  [theme.breakpoints.up('md')]: { display: 'contents', '& > :nth-of-type(n)': { order: 0 } },
}));

function Upcoming(props: {
  rows: readonly Mine[];
  data: LeaveData;
  /** The company's day it is; null until it's known. */
  today: string | null;
  /** The way to ask, shown when there's nothing in the list. */
  ask: ReactNode;
  /** Opens the form that changes this leave. */
  onChange(booking: Booking): void;
  /** The list says something else now: what to tell, and it's read again. */
  onChanged(text: string): void;
  /** What had the focus is gone, and nothing else in the list can take it. */
  onLost(): void;
}) {
  const { t, tag, translator } = useI18n();
  const { library } = useClients();
  const { data } = props;
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const details = useBookingDialog();
  const list = useRef<HTMLUListElement>(null);
  const later = useFocusLater();
  const rows = props.rows.filter((row) => !gone.has(row.booking.id));

  // The empty list's button opened the form, which gave the focus back to it: it goes once the new leave is listed.
  const empty = rows.length === 0;
  const wasEmpty = useRef(empty);
  useEffect(() => {
    if (wasEmpty.current && !empty && document.activeElement === document.body) props.onLost();
    wasEmpty.current = empty;
  });

  const cancel = async (booking: Booking) => {
    setBusy(booking.id);
    setRefusal(null);
    try {
      await decideBooking(library, booking.id, 'cancel', booking.version);
      const row = list.current?.querySelector(`li[data-row="${CSS.escape(booking.id)}"]`);
      const buttons = [...(list.current?.querySelectorAll<HTMLElement>('li button') ?? [])];
      const after = (button: HTMLElement) =>
        row ? (row.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 : false;
      const others = buttons.filter((button) => !row?.contains(button));
      const target = others.find(after) ?? others.at(-1);
      setGone((before) => new Set([...before, booking.id]));
      props.onChanged(t(booking.status === 'requested' ? 'app.leave.home.withdrawn' : 'app.leave.home.cancelled'));
      later(() => (target ? target.focus() : props.onLost()));
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (stale(found.problem)) props.onChanged(t('app.leave.home.changed'));
      else setRefusal({ id: booking.id, problem: found.problem });
    } finally {
      setBusy(null);
    }
  };

  if (empty) {
    return (
      <Quiet
        icon={<EventNoteOutlined fontSize="small" />}
        title={t('app.leave.home.none')}
        text={t('app.leave.home.noneHint')}
        action={props.ask}
      />
    );
  }
  return (
    <List aria-labelledby="leave-upcoming" ref={list}>
      {rows.map(({ booking, allowed }) => {
        const type = data.types.find((item) => item.id === booking.booking_type_id);
        // Managers can't see private leave, so whatever the step is called, HR approves it.
        const waiting = waitingFor(booking, type);
        const waits = waiting && type?.privacy === 'private' ? t('app.leave.home.waitsHr') : waitingText(waiting, t);
        const requested = booking.status === 'requested';
        const started = Date.parse(booking.start) <= Date.now();
        // Leave that has started is HR's to cancel: it would give back days already taken. It can be changed, such as
        // sick leave that lasts longer.
        const mayCancel = allowed.includes('cancel') && (requested || !started);
        const mayChange = allowed.includes('update') && fitsForm(booking, data.zone);
        // Such as leave HR entered before the person had an account: with no button, whom to ask.
        const askHr = !requested && !started && !mayCancel && !mayChange;
        return (
          <Row key={booking.id} data-row={booking.id}>
            <DateTile start={booking.start} zone={data.zone} color={type?.color} />
            <Entry>
              <Box sx={{ minWidth: 0 }}>
                <MuiLink
                  component={Link}
                  {...details.link(booking.id)}
                  variant="subtitle1"
                  underline="hover"
                  sx={{
                    color: 'text.primary',
                    fontWeight: 600,
                    overflowWrap: 'anywhere',
                    [TOUCH]: { '&::after': { content: '""', position: 'absolute', inset: 0 } },
                  }}
                >
                  {type?.name ?? t('app.names.unknown')}
                </MuiLink>
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  <LeaveDays start={booking.start} end={booking.end} zone={data.zone} />
                  {props.today && !started && (
                    <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
                      {' · '}
                      {howFar(daysOf(booking.start, booking.end, data.zone).first, props.today, tag)}
                    </Box>
                  )}
                </Typography>
              </Box>
              <Box
                sx={{
                  display: 'flex',
                  flexFlow: { xs: 'row wrap', md: 'column' },
                  alignItems: { xs: 'center', md: 'flex-start' },
                  gap: { xs: 1, md: 0.5 },
                }}
              >
                <StatusChip status={booking.status} />
                {waits && (
                  <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                    {waits}
                  </Typography>
                )}
              </Box>
              {/* Beside a list of its own, buttons without their edge: the edge is a phone's, where nothing hovers. */}
              <Box
                sx={{
                  justifySelf: 'end',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: { md: 'flex-end' },
                  gap: { xs: 1, md: 0.5 },
                  '& > button': { borderColor: { md: 'transparent' }, color: { md: 'text.secondary' } },
                }}
              >
                {mayChange && (
                  <Button disabled={busy !== null} onClick={() => props.onChange(booking)}>
                    {t('app.leave.change.button')}
                  </Button>
                )}
                {mayCancel && (
                  <ConfirmButton
                    label={t(requested ? 'app.leave.home.withdraw' : 'app.booking.cancel')}
                    confirm={t(requested ? 'app.leave.home.withdrawConfirm' : 'app.booking.cancelConfirm')}
                    disabled={busy !== null}
                    onConfirm={() => void cancel(booking)}
                  />
                )}
                {askHr && (
                  <Typography variant="caption" sx={{ color: 'text.secondary', textAlign: { md: 'right' } }}>
                    {t('app.leave.home.askHr')}
                  </Typography>
                )}
              </Box>
            </Entry>
            {refusal?.id === booking.id && (
              <Box sx={{ gridColumn: '1 / -1' }}>
                <Notice kind="error">{translator.formatProblem(refusal.problem)}</Notice>
              </Box>
            )}
          </Row>
        );
      })}
    </List>
  );
}
