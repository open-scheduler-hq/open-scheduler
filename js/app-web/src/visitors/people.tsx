/**
 * Visitors in the app's own pages: somebody without an account, whose booking came through a booking link (M10 spec
 * §6.5). Everyone who sees the booking reads "Visitor"; whoever approves it, works at the desk or keeps the catalogue
 * is given the name, the email address and the note, and an equipment admin can hand out and delete what is kept.
 */
import DownloadOutlined from '@mui/icons-material/DownloadOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { type Booking, dateFormat, isGuest, type Problem, type Series, type Translator } from '@open-scheduler/core';
import { saveDownload } from '@open-scheduler/elements/plugins';
import { useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { components } from '../api/products-schema';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { Notice } from '../ui/notice';
import { canForget, forgettingText } from './parts';

export type Visitor = components['schemas']['VisitorOut'];
export type Visitors = ReadonlyMap<string, Visitor>;

/** The most bookings one question names. */
export const VISITORS_ASKED = 50;
const NONE: Visitors = new Map();

/**
 * The visitors of those of `bookings` made through a booking link, by the booking's id: none for a reader who isn't
 * given them, or when they can't be read, and "Visitor" stands there then. Nothing is asked without such a booking.
 */
export function useVisitors(bookings: readonly (Booking | Series)[] | undefined): {
  visitors: Visitors;
  reload(): void;
} {
  const { products } = useClients();
  const ids = [...new Set((bookings ?? []).flatMap((item) => (isGuest(item.booked_for) ? [item.id] : [])))].sort();
  const key = ids.join(' ');
  const read = useApi(
    async (signal): Promise<Visitors> => {
      const asked = key === '' ? [] : key.split(' ');
      const parts = Array.from({ length: Math.ceil(asked.length / VISITORS_ASKED) }, (_, index) =>
        asked.slice(index * VISITORS_ASKED, (index + 1) * VISITORS_ASKED),
      );
      const answers = await Promise.allSettled(
        parts.map((booking_id) =>
          unwrap(
            products.GET('/v1/plugins/products/equipment/visitors', { params: { query: { booking_id } }, signal }),
          ),
        ),
      );
      return new Map(
        answers.flatMap((answer) =>
          answer.status === 'fulfilled' ? answer.value.items.map((item) => [item.booking_id, item] as const) : [],
        ),
      );
    },
    [products, key],
  );
  return { visitors: read.data ?? NONE, reload: read.reload };
}

/** A person's name as the app says it: `name`, a visitor's own where the reader is given it, else "Visitor". */
export function personOf(
  t: Translator['t'],
  id: string | null | undefined,
  name: string | null | undefined,
  visitor?: Visitor,
): string | null {
  if (!isGuest(id)) return name ?? null;
  return visitor ? t('app.visitor.person.named', { name: visitor.name }) : t('ui.visitor');
}

/** What a visitor does on their pages is recorded as this: the plugin acts for them. */
const VISITORS_PLUGIN = 'plugin:products';

/** Whose a step in the booking's history is: the visitor's where the plugin acted for them, else `id`'s. */
export function actorOf(id: string | null | undefined, booking: Pick<Booking, 'booked_for'>): string | null {
  return (id === VISITORS_PLUGIN && isGuest(booking.booked_for) ? booking.booked_for : id) ?? null;
}

/** Where an email to `email` alone is written: a `?` or `&`, which may stand in one, would add a subject or readers. */
function mailTo(email: string): string {
  const at = email.lastIndexOf('@');
  return `mailto:${encodeURIComponent(email.slice(0, at))}@${encodeURIComponent(email.slice(at + 1))}`;
}

/** Who asked, under a booking's facts: how to reach them and what they wrote. */
export function VisitorNote(props: { visitor: Visitor }) {
  const { t } = useI18n();
  const { name, email, note, email_confirmed } = props.visitor;
  return (
    <Box sx={{ display: 'grid', gap: 0.5, overflowWrap: 'anywhere' }}>
      <Typography variant="body2">
        {t('app.visitor.person.asked', { name })} <MuiLink href={mailTo(email)}>{email}</MuiLink>
        {!email_confirmed && ` (${t('app.visitor.person.unconfirmed')})`}
      </Typography>
      {note && (
        <Typography variant="body2" sx={{ whiteSpace: 'pre-line' }}>
          {note}
        </Typography>
      )}
    </Box>
  );
}

/**
 * What is kept of a visitor, in a booking's details: until when, and for an equipment admin a copy and its end.
 * `onForgotten`: it was deleted, or (`stays`) goes once the item is back.
 */
export function VisitorData(props: { visitor: Visitor; onForgotten(stays: boolean): void }) {
  const { t, translator, tag, zone } = useI18n();
  const { products } = useClients();
  const { visitor } = props;
  const { forgetting, leaving } = visitor;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const until = dateFormat(tag, { timeZone: zone, dateStyle: 'medium' }).format(new Date(visitor.kept_until));

  async function forget() {
    setBusy(true);
    setProblem(null);
    try {
      const done = await unwrap(
        products.DELETE('/v1/plugins/products/equipment/visitors/{booking_id}', {
          params: { path: { booking_id: visitor.booking_id } },
        }),
      );
      props.onForgotten(done.stays);
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setProblem(found.problem);
    } finally {
      setBusy(false);
    }
  }

  function save() {
    const { forgetting: _, leaving: __, ...kept } = visitor;
    saveDownload(new Blob([JSON.stringify(kept, null, 2)], { type: 'application/json' }), 'visitor.json');
  }

  return (
    <Box sx={{ display: 'grid', gap: 1 }}>
      <VisitorNote visitor={visitor} />
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {leaving ? t('app.visitor.person.leaving') : t('app.visitor.person.until', { until })}
      </Typography>
      {problem && <Notice kind="error">{translator.formatProblem(problem)}</Notice>}
      {forgetting && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
          <Button size="small" startIcon={<DownloadOutlined />} onClick={save}>
            {t('app.visitor.person.save')}
          </Button>
          {canForget({ forgetting, leaving }) && (
            <ConfirmButton
              label={t('app.visitor.person.forget')}
              question={forgettingText(t, forgetting)}
              confirm={t('app.visitor.kept.deleteYes')}
              disabled={busy}
              onConfirm={() => void forget()}
            />
          )}
        </Box>
      )}
    </Box>
  );
}
