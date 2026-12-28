/**
 * Who is off today, approved leave only: a card beside My leave, a line of chips beside the Team calendar's title.
 * There a second one says who is off next week.
 */
import ArrowForwardRounded from '@mui/icons-material/ArrowForwardRounded';
import WavingHandOutlined from '@mui/icons-material/WavingHandOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { weekStartDay } from '@open-scheduler/core';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router';
import { dayStart, nextDay } from '../../admin/zoned';
import { unwrap } from '../../api/problems';
import { type ApiState, useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useWorkspaceToday } from '../../pages/workspace-today';
import { useClients } from '../../session/session';
import { Dialog } from '../../ui/dialog';
import { Loaded } from '../../ui/loaded';
import { PersonAvatar } from '../../ui/person-avatar';
import { type Away, type AwayDays, awayDays, awayIn, readTimeline } from './away';
import type { LeaveData } from './data';
import { Quiet, TypeDot } from './parts';

export interface OffToday {
  read: ApiState<Away[] | undefined>;
  /** The company's day it is; null until it's known. */
  today: string | null;
}

/** Read again when the company's day turns over; `zone`: null while it isn't known. */
export function useOffToday(workspace: string, zone: string | null): OffToday {
  const { library } = useClients();
  const today = useWorkspaceToday(zone);
  const read = useApi(
    // Undefined until the day is known: an empty list would say that nobody is off.
    async (signal): Promise<Away[] | undefined> => {
      if (!today || !zone) return undefined;
      const span = { start: dayStart(today, zone), end: dayStart(nextDay(today), zone) };
      return awayIn(await readTimeline(library, workspace, span, signal), span).filter((item) => !item.requested);
    },
    [library, workspace, zone, today],
  );
  return { read, today };
}

/** The day `days` after `day`. */
const daysAfter = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * The first day of the week after the one `today` is in. The company's weeks start as its country's do, that of its
 * first location, as Resource planning counts them; on Monday without one. `weekStartDay` and `getUTCDay`: 0 Sunday.
 */
function nextWeek(today: string, country: string | null | undefined): string {
  const start = country ? weekStartDay(`und-${country}`) : 1;
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  return daysAfter(today, 7 - ((weekday - start + 7) % 7));
}

/** Who is off in the week after `today`'s (`OffToday`'s), each once; undefined until it's known. */
export function useOffNextWeek(
  workspace: string,
  zone: string,
  today: string | null,
): ApiState<AwayDays[] | undefined> {
  const { library, products } = useClients();
  return useApi(
    async (signal): Promise<AwayDays[] | undefined> => {
      if (!today) return undefined;
      const locations = await unwrap(products.GET('/v1/plugins/products/locations', { signal }));
      const first = nextWeek(today, locations.items[0]?.country);
      const span = { start: dayStart(first, zone), end: dayStart(daysAfter(first, 7), zone) };
      return awayDays(await readTimeline(library, workspace, span, signal), span);
    },
    [library, products, workspace, zone, today],
  );
}

/** "Ben, Vacation, until Jan 13": the day only when it isn't `today`. */
function useAwaySentence(): (away: Away, today: string | null) => string {
  const { t, tag } = useI18n();
  return (away, today) => {
    const words = { name: away.name, type: typeOf(away, t) };
    if (away.until === today) return t('app.leave.calendar.away', words);
    const day = new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
      new Date(`${away.until}T00:00:00Z`),
    );
    return t('app.leave.calendar.awayUntil', { ...words, day });
  };
}

const typeOf = (away: Away, t: (code: string) => string) => away.label || t('app.leave.privateLabel');

export function AwayText(props: { away: Away; today: string | null }) {
  return <>{useAwaySentence()(props.away, props.today)}</>;
}

/**
 * The sentence with the name and the leave drawn apart, the leave behind its type's colour. The text stays the whole
 * sentence, for who hears it or copies it: what joins the two is there, not seen.
 */
function AwayParts(props: { away: Away; today: string | null; data: LeaveData; under?: boolean }) {
  const { t } = useI18n();
  const { away, data } = props;
  const sentence = useAwaySentence()(away, props.today);
  const type = typeOf(away, t);
  const at = sentence.indexOf(type, away.name.length);
  // Another language may turn the sentence round: then it is said as it is.
  if (!sentence.startsWith(away.name) || at < 0) return <>{sentence}</>;
  return (
    <Box
      component="span"
      sx={{
        display: 'flex',
        minWidth: 0,
        ...(props.under ? { flexDirection: 'column' } : { alignItems: 'center', gap: 0.75 }),
      }}
    >
      <Box component="span" sx={{ fontWeight: props.under ? 550 : 600, overflowWrap: 'anywhere' }}>
        {away.name}
      </Box>
      <span className="visually-hidden">{sentence.slice(away.name.length, at)}</span>
      <Box
        component="span"
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 0.75,
          color: 'text.secondary',
          ...(props.under ? { typography: 'body2' } : {}),
        }}
      >
        <TypeDot color={data.types.find((item) => item.name === away.label)?.color} size={props.under ? 8 : 7} />
        <span>{sentence.slice(at)}</span>
      </Box>
    </Box>
  );
}

const keyOf = (away: Away) => `${away.personId} ${away.label}`;

const People = styled('ul')({ margin: 0, padding: '0 0 4px', listStyle: 'none' });

export function OffTodayCard(props: { off: OffToday; data: LeaveData; calendar: string }) {
  const { t } = useI18n();
  const id = useId();
  const { read, today } = props.off;
  const people = read.data ?? [];
  return (
    <Card component="section" aria-labelledby={id}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 2.5, pt: 2, pb: 0.5 }}>
        <Typography id={id} variant="h3" component="h2" sx={{ flex: 1 }}>
          {t('app.leave.calendar.today')}
        </Typography>
        {people.length > 0 && <Chip size="small" aria-hidden="true" label={people.length} />}
      </Box>
      <Box sx={{ '& > .read-loading, & > .read-problem': { mx: 2.5, my: 1.5 } }}>
        <Loaded loading={!read.data && !read.problem} problem={read.problem} reload={read.reload}>
          {people.length === 0 ? (
            <Quiet
              dense
              icon={<WavingHandOutlined fontSize="small" />}
              title={t('app.leave.calendar.nobody')}
              text={t('app.leave.calendar.nobodyHint')}
            />
          ) : (
            <People aria-labelledby={id}>
              {people.map((away) => (
                <Box
                  component="li"
                  key={keyOf(away)}
                  sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 2.5, py: 1 }}
                >
                  <PersonAvatar name={away.name} />
                  <AwayParts away={away} today={today} data={props.data} under />
                </Box>
              ))}
            </People>
          )}
        </Loaded>
      </Box>
      <Box sx={{ borderTop: '1px solid', borderColor: 'divider', px: 1.5, py: 1 }}>
        <Button
          component={Link}
          to={props.calendar}
          variant="text"
          size="small"
          color="primary"
          endIcon={<ArrowForwardRounded />}
        >
          {t('app.leave.home.openCalendar')}
        </Button>
      </Box>
    </Card>
  );
}

/** How high someone in a strip is, in pixels, and so the line. */
const CHIP = 32;

/** Whether the strips have no room for everyone in their line. */
const Short = createContext(false);

const Outer = styled('div')({ position: 'relative', flex: '1 1 100%', minWidth: 0 });

/** The strips as wide as they'd like to be. Without the room for it they are measured still, unseen and unheard. */
const Wished = styled('div')({
  '&[data-short="true"]': {
    position: 'absolute',
    inset: '0 0 auto',
    height: 0,
    overflow: 'hidden',
    visibility: 'hidden',
  },
});

/** The strips beside each other; under each other in a narrow window. */
const Beside = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'flex-start',
  gap: '8px 24px',
  // What went wrong with one of them takes a line of its own where it has no room beside the other.
  '&:has(.read-problem)': { flexWrap: 'wrap' },
  [theme.breakpoints.down('md')]: { '&, &:has(.read-problem)': { flexFlow: 'column' } },
}));

/**
 * The strips in the title's line: everyone in them, with the leave. Where the line has no room for that, each strip is
 * a button with the names that do, which opens a dialog with everyone: the line never takes more from the calendar.
 */
export function Strips(props: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const wished = useRef<HTMLDivElement>(null);
  const [short, setShort] = useState(false);
  const look = useCallback(() => {
    if (outer.current && wished.current) setShort(wished.current.offsetWidth > outer.current.clientWidth);
  }, []);
  // After every drawing, before it is seen: others may be off now. And whenever the room changes.
  useLayoutEffect(look);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(look);
    for (const element of [outer.current, wished.current]) if (element) sizes.observe(element);
    return () => sizes.disconnect();
  }, [look]);
  return (
    <Outer ref={outer}>
      <Wished data-short={short}>
        <Beside ref={wished} sx={{ width: 'max-content' }}>
          {props.children}
        </Beside>
      </Wished>
      {short && (
        <Short.Provider value={true}>
          <Beside>{props.children}</Beside>
        </Short.Provider>
      )}
    </Outer>
  );
}

/** Someone who is off: what a strip says of them, and what the dialog does. */
interface Someone {
  readonly key: string;
  readonly name: string;
  readonly said: ReactNode;
  readonly row: ReactNode;
}

/** One of the strips: who is off, or `nobody`, which is said instead. */
function Strip(props: {
  title: string;
  read: ApiState<unknown>;
  loading: boolean;
  people: readonly Someone[];
  nobody?: string;
}) {
  const { title, read, people } = props;
  const id = useId();
  const short = useContext(Short);
  if (short && people.length > 0 && !read.problem) return <ShortStrip title={title} people={people} />;
  return (
    <Box
      component="section"
      sx={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 1.5,
        minWidth: 0,
        // What went wrong is as wide as it needs to be read, under the title where that leaves it no room.
        ...(short && read.problem
          ? {
              flexWrap: 'wrap',
              flex: { md: '3 1 27rem' },
              maxWidth: '100%',
              '& > .read-problem': { flex: '1 1 15rem', minWidth: 0 },
            }
          : {}),
      }}
    >
      <Typography
        id={id}
        variant="subtitle2"
        component="h2"
        sx={{ flex: 'none', lineHeight: `${CHIP}px`, color: 'text.secondary' }}
      >
        {title}
      </Typography>
      <Loaded loading={props.loading} line problem={read.problem} reload={read.reload}>
        {people.length === 0 ? (
          <Typography variant="body2" sx={{ lineHeight: `${CHIP}px` }}>
            {props.nobody}
          </Typography>
        ) : (
          <Chips aria-labelledby={id}>
            {people.map((person) => (
              <li key={person.key}>
                <Chip
                  variant="outlined"
                  avatar={<PersonAvatar name={person.name} size={24} />}
                  label={person.said}
                  sx={{ height: CHIP, borderRadius: 4, bgcolor: 'background.paper' }}
                />
              </li>
            ))}
          </Chips>
        )}
      </Loaded>
    </Box>
  );
}

const Chips = styled('ul')({
  // What only a screen reader reads is placed absolutely, and would widen the page instead of this list.
  position: 'relative',
  display: 'flex',
  gap: 8,
  margin: 0,
  padding: 0,
  listStyle: 'none',
});

/** "Off today 3 Ben, Cleo, D…": how many and the names there is room for; its dialog has everyone and their leave. */
function ShortStrip(props: { title: string; people: readonly Someone[] }) {
  const { title, people } = props;
  const [open, setOpen] = useState(false);
  return (
    <Typography
      variant="subtitle2"
      component="h2"
      sx={{
        display: 'flex',
        // Beside each other they share the line, and none takes more than it needs, or less than how many are off.
        minWidth: { xs: 0, md: 'min(14rem, 100%)' },
        flex: { md: '1 1 0' },
        maxWidth: { xs: '100%', md: 'max-content' },
      }}
    >
      <Button
        variant="outlined"
        size="small"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        sx={{ minWidth: 0, minHeight: CHIP, gap: 1, justifyContent: 'flex-start', whiteSpace: 'nowrap' }}
      >
        {/* The spaces are for its name; its parts stand apart by the gap. */}
        <Box component="span" sx={{ flex: 'none', color: 'text.secondary' }}>
          {title}
        </Box>{' '}
        <span>{people.length}</span>{' '}
        {/* Seen only: forty names would be read out for the title and again for the button. The dialog has them. */}
        <Box
          component="span"
          aria-hidden="true"
          sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: 400 }}
        >
          {people.map((person) => person.name).join(', ')}
        </Box>
      </Button>
      {open && (
        <Dialog title={title} maxWidth="xs" onClose={() => setOpen(false)}>
          <People aria-label={title}>
            {people.map((person) => (
              <Box component="li" key={person.key} sx={{ display: 'flex', alignItems: 'center', gap: 1.5, py: 1 }}>
                <PersonAvatar name={person.name} />
                {person.row}
              </Box>
            ))}
          </People>
        </Dialog>
      )}
    </Typography>
  );
}

export function OffTodayStrip(props: { off: OffToday; data: LeaveData }) {
  const { t } = useI18n();
  const { read, today } = props.off;
  const said = (away: Away, under: boolean) => <AwayParts away={away} today={today} data={props.data} under={under} />;
  return (
    <Strip
      title={t('app.leave.calendar.today')}
      read={read}
      loading={!read.data && !read.problem}
      nobody={t('app.leave.calendar.nobody')}
      people={(read.data ?? []).map((away) => ({
        key: keyOf(away),
        name: away.name,
        said: said(away, false),
        row: said(away, true),
      }))}
    />
  );
}

/** Who is off next week, with the days; nothing while it isn't known, nor when nobody is. */
export function OffNextWeekStrip(props: { read: ApiState<AwayDays[] | undefined> }) {
  const { t, tag } = useI18n();
  const { read } = props;
  if (!read.problem && !read.data?.length) return null;
  const format = new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const at = (day: string) => new Date(`${day}T00:00:00Z`);
  const said = ({ name, days }: AwayDays, under: boolean) => (
    <Box
      component="span"
      sx={{ display: 'flex', minWidth: 0, ...(under ? { flexDirection: 'column' } : { gap: 0.75 }) }}
    >
      <Box component="span" sx={{ fontWeight: under ? 550 : 600, overflowWrap: 'anywhere' }}>
        {name}
      </Box>
      <span className="visually-hidden">, </span>
      <Box component="span" sx={{ color: 'text.secondary', ...(under ? { typography: 'body2' } : {}) }}>
        {days.map(({ first, last }) => format.formatRange(at(first), at(last))).join(', ')}
      </Box>
    </Box>
  );
  return (
    <Strip
      title={t('app.leave.calendar.nextWeek')}
      read={read}
      loading={false}
      people={(read.data ?? []).map((away) => ({
        key: away.personId,
        name: away.name,
        said: said(away, false),
        row: said(away, true),
      }))}
    />
  );
}
