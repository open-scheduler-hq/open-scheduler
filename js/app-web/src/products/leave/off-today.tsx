/** Who is off today, approved leave only: a card beside My leave, a line of chips over the Team calendar. */
import ArrowForwardRounded from '@mui/icons-material/ArrowForwardRounded';
import WavingHandOutlined from '@mui/icons-material/WavingHandOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { useId } from 'react';
import { Link } from 'react-router';
import { dayStart, nextDay } from '../../admin/zoned';
import { type ApiState, useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useWorkspaceToday } from '../../pages/workspace-today';
import { useClients } from '../../session/session';
import { Loaded } from '../../ui/loaded';
import { PersonAvatar } from '../../ui/person-avatar';
import { type Away, awayIn, readTimeline } from './away';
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

/** One line of people, which a phone scrolls sideways. */
const Chips = styled('ul')(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  gap: 8,
  minWidth: 0,
  margin: 0,
  padding: 0,
  listStyle: 'none',
  [theme.breakpoints.down('sm')]: {
    // `relative`: what only a screen reader reads is placed absolutely, and would widen the page instead of this list.
    position: 'relative',
    flexWrap: 'nowrap',
    overflowX: 'auto',
    scrollbarWidth: 'none',
  },
}));

export function OffTodayStrip(props: { off: OffToday; data: LeaveData }) {
  const { t } = useI18n();
  const id = useId();
  const { read, today } = props.off;
  return (
    <Box component="section" sx={{ display: 'flex', alignItems: 'center', gap: 1.5, minWidth: 0 }}>
      <Typography id={id} variant="subtitle2" component="h2" sx={{ flex: 'none', color: 'text.secondary' }}>
        {t('app.leave.calendar.today')}
      </Typography>
      <Loaded loading={!read.data && !read.problem} problem={read.problem} reload={read.reload}>
        {read.data?.length === 0 ? (
          <Typography variant="body2">{t('app.leave.calendar.nobody')}</Typography>
        ) : (
          <Chips aria-labelledby={id}>
            {read.data?.map((away) => (
              <li key={keyOf(away)}>
                <Chip
                  variant="outlined"
                  avatar={<PersonAvatar name={away.name} size={24} />}
                  label={<AwayParts away={away} today={today} data={props.data} />}
                  sx={{ height: 32, borderRadius: 4, bgcolor: 'background.paper' }}
                />
              </li>
            ))}
          </Chips>
        )}
      </Loaded>
    </Box>
  );
}
