/**
 * My leave's cards: what is left of each allowance and how it's used, the next time off, and days worth taking beside
 * a public holiday. They say everything `<os-balances>` says of an allowance, in its own texts where they say the
 * same, so what a plugin puts in their place shows here too; that element stays for other pages and for host apps.
 */
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import BeachAccessOutlined from '@mui/icons-material/BeachAccessOutlined';
import EventAvailableOutlined from '@mui/icons-material/EventAvailableOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import LinearProgress from '@mui/material/LinearProgress';
import MuiLink from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { type Booking, type Translator, usedWithoutRequested } from '@open-scheduler/core';
import { type ReactNode, useId } from 'react';
import { Link } from 'react-router';
import { formatAmount, formatDay } from '../../admin/numbers';
import { useI18n } from '../../i18n/provider';
import { Loaded } from '../../ui/loaded';
import { MenuButton } from '../../ui/menu-button';
import { dayRange } from '../../ui/when';
import { type Balance, type Bridge, type CardData, cardName } from './balances';
import type { LeaveData } from './data';
import { type Days, daysOf } from './dates';
import { LeaveDays } from './days';
import { paletteOf, TypeDot, tint } from './parts';

/** The cards beside each other, as many as fit; on a phone one under the other. */
export const Cards = styled('ul')({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 236px), 1fr))',
  gap: 16,
  margin: 0,
  padding: 0,
  listStyle: 'none',
});

/** A card: what it is about, small, with a sign or a year at its right; then its content. */
function Tile(props: { title: string; end?: ReactNode; children: ReactNode }) {
  return (
    <Card component="li" sx={{ display: 'flex', flexDirection: 'column', minWidth: 0, p: 2.5 }}>
      <Box
        sx={{
          display: 'flex',
          justifyContent: 'space-between',
          gap: 1,
          typography: 'subtitle2',
          color: 'text.secondary',
        }}
      >
        <Typography variant="subtitle2" component="h2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          {props.title}
        </Typography>
        {props.end}
      </Box>
      {props.children}
    </Card>
  );
}

/** Where a card will be. */
export function CardComing() {
  return (
    <Card component="li" sx={{ p: 2.5, minHeight: 184 }}>
      <Loaded loading problem={null} reload={() => undefined}>
        {null}
      </Loaded>
    </Card>
  );
}

/** What a card says first, large. */
function Large(props: { children: ReactNode }) {
  return (
    <Typography
      component="p"
      sx={{
        mt: 1,
        fontSize: 26,
        lineHeight: 1.25,
        fontWeight: 650,
        letterSpacing: '-0.02em',
        overflowWrap: 'anywhere',
      }}
    >
      {props.children}
    </Typography>
  );
}

/** What stands at a card's lower edge, however high its neighbours are. */
const Foot = styled('div')({ marginTop: 'auto', paddingTop: 16 });

/** "2027" for a calendar year, "Apr 2026 – Mar 2027" for another one, else the days; nothing without a period. */
function periodName(balance: Balance, i18n: { t: Translator['t']; tag: string }): string | null {
  const { period_start: start, period_end: end } = balance;
  if (!start || !end) return null;
  if (start.endsWith('-01-01') && end === `${start.slice(0, 4)}-12-31`) return start.slice(0, 4);
  return i18n.t('ui.balances.period', { start: formatDay(start, i18n.tag), end: formatDay(end, i18n.tag) });
}

const PARTS = ['taken', 'planned', 'waiting'] as const;
type Part = (typeof PARTS)[number];

/** How the parts are told apart, in the line and at their numbers. */
const partColor = (part: Part) => (theme: Parameters<typeof paletteOf>[0]) => {
  const { primary, warning } = paletteOf(theme);
  return { taken: primary.main, planned: tint(primary.main, 45), waiting: tint(warning.main, 60) }[part];
};

/** Days taken, planned and waiting on one thin line: MUI's own progress line, with a box for each part over it. */
function UseLine(props: { amounts: Record<Part, number>; total: number; name: string; says: string }) {
  const { amounts, total } = props;
  const share = (value: number) => (total > 0 ? Math.min(100, Math.max(0, (value / total) * 100)) : 0);
  const used = share(amounts.taken + amounts.planned + amounts.waiting);
  return (
    <Box sx={{ position: 'relative', my: 2 }}>
      <LinearProgress
        variant="determinate"
        value={used}
        aria-label={props.name}
        aria-valuetext={props.says}
        sx={{ bgcolor: 'action.hover', '& .MuiLinearProgress-bar': { opacity: 0 } }}
      />
      <Box
        aria-hidden="true"
        sx={{ position: 'absolute', inset: 0, display: 'flex', overflow: 'hidden', borderRadius: 99 }}
      >
        {PARTS.map((part) => (
          <Box
            key={part}
            style={{ width: `${share(amounts[part])}%` }}
            sx={{ flex: 'none', bgcolor: partColor(part), '&:last-of-type': { borderRadius: '0 99px 99px 0' } }}
          />
        ))}
      </Box>
    </Box>
  );
}

/** `explained`: the page that says where the days come from; left out where none does. */
export function BalanceCard({ quota, balance, explained }: CardData & { explained?: string | undefined }) {
  const { t, tag } = useI18n();
  const { unit } = quota;
  const name = cardName({ quota, balance });
  const { allowance, allowance_full: full = null, granted, deducted, used, requested, remaining } = balance;
  const planned = balance.used_future ?? 0;
  const decided = usedWithoutRequested(balance);
  const amounts = { taken: balance.used_past ?? decided - planned, planned, waiting: requested };
  // What can be used of it now: what has expired is in neither number.
  const total = remaining + used;
  const said = (value: number) => t('ui.balances.amount', { amount: value, unit });
  const prorated = allowance !== null && full !== null && full !== allowance;
  // What makes the number after "of", when that isn't simply the allowance.
  const facts = [
    ...(allowance !== null && (prorated || granted || deducted)
      ? [
          prorated
            ? t('ui.balances.allowance_of_full', { amount: said(allowance), full: said(full) })
            : t('ui.balances.allowance', { amount: said(allowance) }),
        ]
      : []),
    ...(granted ? [t('ui.balances.granted', { amount: said(granted) })] : []),
    ...(deducted ? [t('ui.balances.deducted', { amount: said(deducted) })] : []),
  ];
  const summary = [
    t('ui.balances.used', { amount: said(decided) }),
    ...(requested ? [t('ui.balances.requested', { amount: said(requested) })] : []),
    t('ui.balances.left', { amount: said(remaining) }),
  ].join(', ');
  return (
    <Tile
      title={name}
      end={<Box sx={{ flex: 'none', fontVariantNumeric: 'tabular-nums' }}>{periodName(balance, { t, tag })}</Box>}
    >
      <Box component="p" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 1, m: 0, mt: 1 }}>
        <Box
          component="span"
          sx={{
            fontSize: 40,
            lineHeight: 1,
            fontWeight: 650,
            letterSpacing: '-0.03em',
            fontVariantNumeric: 'tabular-nums',
            color: remaining < 0 ? 'error.main' : 'text.primary',
          }}
        >
          {formatAmount(remaining, tag)}
        </Box>
        <Typography variant="body2" component="span" sx={{ color: 'text.secondary' }}>
          {total > 0
            ? t('app.leave.home.leftOf', { total, unit })
            : t('app.leave.home.left', { amount: remaining, unit })}
        </Typography>
      </Box>
      {explained && (
        <Box sx={{ mt: 0.5 }}>
          <MuiLink component={Link} to={explained} variant="body2">
            {t('app.leave.home.explained')}
          </MuiLink>
        </Box>
      )}
      <UseLine amounts={amounts} total={total} name={name} says={summary} />
      <Box
        sx={{
          mt: 'auto',
          display: 'grid',
          gridTemplateColumns: 'repeat(3, auto)',
          justifyContent: 'space-between',
          gap: 1,
        }}
      >
        {PARTS.map((part) => (
          <div key={part}>
            <Box
              sx={{ display: 'flex', alignItems: 'center', gap: 0.75, typography: 'caption', color: 'text.secondary' }}
            >
              <Box
                component="span"
                aria-hidden="true"
                sx={{ flex: 'none', width: 8, height: 8, borderRadius: '50%', bgcolor: partColor(part) }}
              />
              <span>{t(`app.leave.home.${part}`)}</span>
            </Box>
            <Typography variant="body2" sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
              {formatAmount(amounts[part], tag)}
            </Typography>
          </div>
        ))}
      </Box>
      {(facts.length > 0 || balance.expiring.length > 0) && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: '2px 12px', mt: 1.5, typography: 'caption' }}>
          {facts.map((fact) => (
            <Box key={fact} component="span" sx={{ color: 'text.secondary' }}>
              {fact}
            </Box>
          ))}
          {balance.expiring.map((item) => (
            <Box key={`${item.on} ${item.amount}`} component="span" sx={{ color: 'warning.main' }}>
              {t('ui.balances.expires', { amount: said(item.amount), date: formatDay(item.on, tag) })}
            </Box>
          ))}
        </Box>
      )}
    </Tile>
  );
}

/** How far off `day` is from `today`: "in 6 days", "in 5 weeks", "tomorrow". */
export function howFar(day: string, today: string, tag: string): string {
  const days = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const format = new Intl.RelativeTimeFormat(tag, { numeric: 'auto' });
  if (days < 14) return format.format(Math.max(0, days), 'day');
  if (days < 63) return format.format(Math.round(days / 7), 'week');
  return format.format(Math.round(days / 30.4), 'month');
}

/**
 * The first of the person's leave that isn't over. It may still wait for its approval, and then says so; nobody is
 * away on it before that, even once its first day has come.
 */
export function NextCard(props: { booking: Booking | undefined; data: LeaveData; today: string }) {
  const { t, tag } = useI18n();
  const { booking, data, today } = props;
  const type = data.types.find((item) => item.id === booking?.booking_type_id);
  const first = booking && daysOf(booking.start, booking.end, data.zone).first;
  const begun = booking !== undefined && Date.parse(booking.start) <= Date.now();
  const waiting = booking?.status === 'requested';
  return (
    <Tile title={t('app.leave.home.next')} end={<BeachAccessOutlined fontSize="small" aria-hidden="true" />}>
      <Large>
        {!booking || !first
          ? t('app.leave.home.nextNone')
          : begun
            ? t(waiting ? 'app.status.requested' : 'app.leave.home.away')
            : howFar(first, today, tag)}
      </Large>
      {booking ? (
        <Foot sx={{ display: 'flex', alignItems: 'baseline', gap: 1 }}>
          <TypeDot color={type?.color} />
          <Typography variant="body2" sx={{ minWidth: 0, color: 'text.secondary' }}>
            <Box component="span" sx={{ color: 'text.primary', fontWeight: 600 }}>
              {type?.name ?? t('app.names.unknown')}
            </Box>
            {' · '}
            <LeaveDays start={booking.start} end={booking.end} zone={data.zone} />
            {waiting && !begun && ` · ${t('app.status.requested')}`}
          </Typography>
        </Foot>
      ) : (
        <Typography variant="body2" sx={{ mt: 1, color: 'text.secondary' }}>
          {t('app.leave.home.nextHint')}
        </Typography>
      )}
    </Tile>
  );
}

/** Days that follow each other as one: Monday and Tuesday are "Jan 4 – 5, 2027". */
function runs(days: readonly string[]): { first: string; last: string }[] {
  const found: { first: string; last: string }[] = [];
  for (const day of days) {
    const before = found.at(-1);
    if (before && Date.parse(day) - Date.parse(before.last) === 86_400_000) before.last = day;
    else found.push({ first: day, last: day });
  }
  return found;
}

/** What one suggestion says: how long it is, the days to take for it, and the holiday that makes it. */
function useBridge(): (bridge: Bridge) => { off: string; takes: string; span: string } {
  const { t, tag } = useI18n();
  const list = new Intl.ListFormat(tag, { type: 'conjunction' });
  return ({ take, off, holidays }) => ({
    off: t('app.leave.home.bridgeOff', { days: off.days }),
    takes: t('app.leave.home.bridgeTakes', {
      count: take.length,
      dates: list.format(runs(take).map(({ first, last }) => dayRange(first, last, tag))),
    }),
    span: t('app.leave.home.bridgeSpan', { days: dayRange(off.from, off.to, tag), holidays: list.format(holidays) }),
  });
}

const daysToTake = ({ take, off }: Bridge): Days => {
  const first = take[0] ?? off.from;
  return { first, last: take.at(-1) ?? first, firstPart: 'day', lastPart: 'day' };
};

/** The first suggestion, with the others in a menu; each opens the form with its days. */
export function BridgeCard(props: { bridges: readonly [Bridge, ...Bridge[]]; onTake(days: Days): void }) {
  const { t } = useI18n();
  const say = useBridge();
  const id = useId();
  const [first, ...others] = props.bridges;
  const words = say(first);
  return (
    <Tile title={t('app.leave.home.bridge')} end={<AutoAwesomeOutlined fontSize="small" aria-hidden="true" />}>
      <Large>{words.off}</Large>
      <Typography variant="body2" id={id} sx={{ color: 'text.secondary' }}>
        {words.takes}
        <br />
        {words.span}
      </Typography>
      <Foot sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mx: -1.25, mb: -0.75 }}>
        <Button
          size="small"
          variant="text"
          color="primary"
          startIcon={<EventAvailableOutlined />}
          aria-describedby={id}
          onClick={() => props.onTake(daysToTake(first))}
        >
          {t('app.leave.home.bridgeBook')}
        </Button>
        {others.length > 0 && (
          <MenuButton label={t('app.leave.home.bridgeMore', { count: others.length })} look="quiet">
            {(close) =>
              others.map((bridge) => {
                const { off, takes, span } = say(bridge);
                return (
                  <MenuItem
                    key={`${bridge.off.from} ${bridge.take.join()}`}
                    sx={{ whiteSpace: 'normal' }}
                    onClick={() => {
                      close();
                      props.onTake(daysToTake(bridge));
                    }}
                  >
                    <Box component="span" sx={{ py: 0.25 }}>
                      <Box component="span" sx={{ display: 'block', fontWeight: 600 }}>
                        {off}
                      </Box>
                      <Box component="span" sx={{ display: 'block', typography: 'body2', color: 'text.secondary' }}>
                        {takes}
                        <br />
                        {span}
                      </Box>
                    </Box>
                  </MenuItem>
                );
              })
            }
          </MenuButton>
        )}
      </Foot>
    </Tile>
  );
}
