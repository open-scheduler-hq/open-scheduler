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
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { dayStart, nextDay } from '../../admin/zoned';
import { unwrap } from '../../api/problems';
import { type ApiState, useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useWorkspaceToday } from '../../pages/workspace-today';
import { useClients } from '../../session/session';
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

/** How high someone in a strip is, in pixels, and so a line of them. */
const CHIP = 32;

/** One line of people: those without room in it are behind a button; a phone scrolls it sideways. */
const Chips = styled('ul')(({ theme }) => ({
  // What only a screen reader reads is placed absolutely, and would widen the page instead of this list.
  position: 'relative',
  display: 'flex',
  flexWrap: 'wrap',
  gap: 8,
  minWidth: 0,
  margin: 0,
  padding: 0,
  listStyle: 'none',
  '&[data-all="false"]': { maxHeight: CHIP, overflow: 'hidden' },
  [theme.breakpoints.down('sm')]: {
    flexWrap: 'nowrap',
    '&[data-all="false"]': { overflowX: 'auto' },
    scrollbarWidth: 'none',
  },
}));

/** The two strips, beside each other where there is room. */
export const Strips = styled('div')(({ theme }) => ({
  display: 'flex',
  flex: '1 1 100%',
  alignItems: 'flex-start',
  gap: '8px 24px',
  minWidth: 0,
  [theme.breakpoints.down('md')]: { flexDirection: 'column', alignItems: 'stretch' },
}));

/** As wide as its people; two that don't fit beside each other share the room. */
const Line = styled('section')({ display: 'flex', alignItems: 'flex-start', gap: 12, minWidth: 0 });

/** One of the lines: what it says, then `children`, which gets the title's id. */
function Strip(props: { title: string; children(id: string): ReactNode }) {
  const id = useId();
  return (
    <Line>
      <Typography
        id={id}
        variant="subtitle2"
        component="h2"
        sx={{ flex: 'none', lineHeight: `${CHIP}px`, color: 'text.secondary' }}
      >
        {props.title}
      </Typography>
      {props.children(id)}
    </Line>
  );
}

/** The people of a strip, in one line; what has no room in it comes with the button after it, which says how many. */
function InOneLine(props: { labelledBy: string; children: ReactNode }) {
  const { t } = useI18n();
  const list = useRef<HTMLUListElement>(null);
  const [behind, setBehind] = useState(0);
  const [all, setAll] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: other people may take more room, or less.
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const look = () => {
      const people = [...element.children] as HTMLElement[];
      const first = people[0]?.offsetTop ?? 0;
      setBehind(people.filter((person) => person.offsetTop > first).length);
    };
    look();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(look);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [props.children]);
  return (
    <>
      <Chips ref={list} aria-labelledby={props.labelledBy} data-all={all && behind > 0}>
        {props.children}
      </Chips>
      {behind > 0 && (
        <Button
          size="small"
          variant="text"
          aria-expanded={all}
          onClick={() => setAll(!all)}
          sx={{ flex: 'none', minWidth: 0, minHeight: CHIP, whiteSpace: 'nowrap' }}
        >
          {all ? t('app.leave.calendar.fewer') : t('app.leave.calendar.more', { count: behind })}
        </Button>
      )}
    </>
  );
}

/** Someone in a strip, and what is said of them. */
function Someone(props: { name: string; children: ReactNode }) {
  return (
    <li>
      <Chip
        variant="outlined"
        avatar={<PersonAvatar name={props.name} size={24} />}
        label={props.children}
        sx={{ height: CHIP, borderRadius: 4, bgcolor: 'background.paper' }}
      />
    </li>
  );
}

export function OffTodayStrip(props: { off: OffToday; data: LeaveData }) {
  const { t } = useI18n();
  const { read, today } = props.off;
  return (
    <Strip title={t('app.leave.calendar.today')}>
      {(id) => (
        <Loaded loading={!read.data && !read.problem} line problem={read.problem} reload={read.reload}>
          {read.data?.length === 0 ? (
            <Typography variant="body2" sx={{ lineHeight: `${CHIP}px` }}>
              {t('app.leave.calendar.nobody')}
            </Typography>
          ) : (
            <InOneLine labelledBy={id}>
              {read.data?.map((away) => (
                <Someone key={keyOf(away)} name={away.name}>
                  <AwayParts away={away} today={today} data={props.data} />
                </Someone>
              ))}
            </InOneLine>
          )}
        </Loaded>
      )}
    </Strip>
  );
}

/** Who is off next week, with the days; nothing while it isn't known, nor when nobody is. */
export function OffNextWeekStrip(props: { read: ApiState<AwayDays[] | undefined> }) {
  const { t, tag } = useI18n();
  const { read } = props;
  if (!read.problem && !read.data?.length) return null;
  const format = new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const at = (day: string) => new Date(`${day}T00:00:00Z`);
  return (
    <Strip title={t('app.leave.calendar.nextWeek')}>
      {(id) => (
        <Loaded loading={false} problem={read.problem} reload={read.reload}>
          <InOneLine labelledBy={id}>
            {read.data?.map(({ personId, name, days }) => (
              <Someone key={personId} name={name}>
                <Box component="span" sx={{ fontWeight: 600 }}>
                  {name}
                </Box>
                <span className="visually-hidden">, </span>
                <Box component="span" sx={{ ml: 0.75, color: 'text.secondary' }}>
                  {days.map(({ first, last }) => format.formatRange(at(first), at(last))).join(', ')}
                </Box>
              </Someone>
            ))}
          </InOneLine>
        </Loaded>
      )}
    </Strip>
  );
}
