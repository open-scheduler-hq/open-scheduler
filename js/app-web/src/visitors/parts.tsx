/** What the visitors' pages share: a picture, the times to pick, who asks, and what is kept of them. */
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { dateFormat, type Translator } from '@open-scheduler/core';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { unwrap } from '../api/problems';
import type { components } from '../api/products-schema';
import { useI18n } from '../i18n/provider';
import type { TimeErrors, Times } from '../products/equipment/book';
import { useClients } from '../session/session';
import { DayField, TimeField } from '../ui/day-field';
import { Field, TextAreaField } from '../ui/field';
import { useFormState } from '../ui/form';
import { type FreeSpan, inStretch, type LinkShown, startPicked } from './times';

export const MAX_NOTE = 1000;

/** The picture of one of the link's items, or nothing: it's read with the link's code, never by an address. */
export function VisitorPicture(props: { code: string; item: string; small?: boolean }) {
  const { visitors } = useClients();
  const [url, setUrl] = useState<string | null>(null);
  const { code, item } = props;
  useEffect(() => {
    let made: string | null = null;
    let live = true;
    const asked = visitors.POST('/v1/plugins/products/visitors/picture', {
      body: { link: code, item_id: item },
      parseAs: 'blob',
    });
    unwrap(asked).then(
      (picture) => {
        if (!live || !(picture instanceof Blob)) return;
        made = URL.createObjectURL(picture);
        setUrl(made);
      },
      () => undefined, // the page does without it
    );
    return () => {
      live = false;
      setUrl(null);
      if (made) URL.revokeObjectURL(made);
    };
  }, [visitors, code, item]);
  const size = props.small ? { width: 56, height: 56, flex: 'none' } : { width: '100%', aspectRatio: '16 / 9' };
  return (
    <Box sx={{ ...size, borderRadius: 1, overflow: 'hidden', backgroundColor: 'action.hover' }}>
      {url && (
        <Box
          component="img"
          src={url}
          alt=""
          sx={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }}
        />
      )}
    </Box>
  );
}

/** The start and the end. The end follows the start; a form they stand in isn't sent while one of them is wrong. */
export function TimeFields(props: { link: LinkShown; times: Times; errors: TimeErrors; onChange(times: Times): void }) {
  const { t } = useI18n();
  const { link, times, onChange } = props;
  const id = useId();
  const { guard } = useFormState();
  const wrong = useRef(false);
  wrong.current = props.errors.start !== undefined || props.errors.end !== undefined;
  useEffect(() => guard(() => !wrong.current), [guard]);
  const start = props.errors.start && t(props.errors.start);
  const end = props.errors.end && t(props.errors.end);
  const days = link.whole_days;
  const move = (next: { day: string; time: string }) => onChange(startPicked(link, times, next));
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: days ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 11fr) minmax(0, 9fr)',
        gap: 2,
        // On the narrowest phones a day or "07:00 PM" would be cut beside another field: each has its own line.
        [`@media (max-width: ${days ? 379.95 : 359.95}px)`]: { gridTemplateColumns: 'minmax(0, 1fr)' },
      }}
    >
      <DayField
        name="startDay"
        required
        label={t(days ? 'app.visitor.time.firstDay' : 'app.equipment.find.startDay')}
        value={times.startDay}
        min={link.today}
        {...(link.last_day ? { max: link.last_day } : {})}
        error={start}
        {...(days ? {} : { errorId: `${id}-start`, showError: false })}
        onChange={(day) => move({ day, time: times.startTime })}
      />
      {!days && (
        <TimeField
          name="startTime"
          required
          label={t('app.equipment.find.startTime')}
          step={link.minute_step}
          value={times.startTime}
          error={start}
          errorId={`${id}-start`}
          onChange={(time) => move({ day: times.startDay, time })}
        />
      )}
      <DayField
        name="endDay"
        required
        label={t(days ? 'app.visitor.time.lastDay' : 'app.equipment.find.endDay')}
        value={times.endDay}
        min={link.today}
        error={end}
        {...(days ? {} : { errorId: `${id}-end`, showError: false })}
        onChange={(endDay) => onChange({ ...times, endDay })}
      />
      {!days && (
        <TimeField
          name="endTime"
          required
          label={t('app.equipment.find.endTime')}
          step={link.minute_step}
          value={times.endTime}
          error={end}
          errorId={`${id}-end`}
          onChange={(endTime) => onChange({ ...times, endTime })}
        />
      )}
    </Box>
  );
}

/** When the item is free on the day picked: each stretch a button that takes it. */
export function Stretches(props: {
  link: LinkShown;
  times: Times;
  spans: readonly FreeSpan[];
  onChange(times: Times): void;
}) {
  const { t, tag } = useI18n();
  const { link, times, spans } = props;
  const id = useId();
  if (spans.length === 0) {
    return <Typography sx={{ color: 'text.secondary' }}>{t('app.visitor.time.nothing')}</Typography>;
  }
  const clock = dateFormat(tag, { timeZone: link.time_zone, timeStyle: 'short' });
  return (
    <div>
      <Typography id={id} variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
        {t('app.visitor.time.free')}
      </Typography>
      <Box role="group" aria-labelledby={id} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        {spans.map((span) => (
          <Chip
            key={span.start}
            component="button"
            type="button"
            clickable
            variant="outlined"
            label={clock.formatRange(new Date(span.start), new Date(span.end))}
            onClick={() => props.onChange(inStretch(link, span, times))}
            sx={{
              position: 'relative',
              height: 36,
              px: 0.5,
              '&::after': { content: '""', position: 'absolute', inset: '-4px 0' },
            }}
          />
        ))}
      </Box>
    </div>
  );
}

/** Who asks, and a word to whoever decides; `before`: what was entered for a request that is changed. */
export function ContactFields(props: { link: LinkShown; before: Contact | undefined }) {
  const { t } = useI18n();
  const { link, before } = props;
  return (
    <>
      <Field
        name="name"
        label={t('app.visitor.contact.name')}
        autoComplete="name"
        required
        maxLength={200}
        defaultValue={before?.name ?? ''}
      />
      <Field
        name="email"
        type="email"
        label={t('app.visitor.contact.email')}
        hint={
          link.by_email
            ? t('app.visitor.contact.emailHint')
            : t('app.visitor.contact.emailToReach', { organization: link.organization })
        }
        autoComplete="email"
        required
        maxLength={254}
        defaultValue={before?.email ?? ''}
      />
      <TextAreaField
        name="note"
        label={t('app.visitor.contact.note')}
        rows={2}
        maxLength={MAX_NOTE}
        defaultValue={before?.note ?? ''}
      />
    </>
  );
}

/** What is kept, for how long, and the organization's own page about it. */
export function Kept(props: { link: LinkShown }) {
  const { t } = useI18n();
  return (
    <Small>
      {t('app.visitor.kept.before', { organization: props.link.organization })} <Privacy url={props.link.privacy_url} />
    </Small>
  );
}

export function Privacy(props: { url: string | null }) {
  const { t } = useI18n();
  if (!props.url) return null;
  return (
    <MuiLink href={props.url} target="_blank" rel="noopener noreferrer">
      {t('app.visitor.kept.privacy')}
    </MuiLink>
  );
}

export function Small(props: { children: ReactNode }) {
  return (
    <Typography variant="body2" component="p" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>
      {props.children}
    </Typography>
  );
}

type Forgetting = components['schemas']['Forgetting'];

/** Whether there is something to delete now: not once only loans are left that go when they are back. */
export function canForget(of: { forgetting: Forgetting; leaving: boolean }): boolean {
  return !of.leaving || of.forgetting.now > 0;
}

/** What deleting a visitor's data does, a sentence each: it's about all that was asked for with their address. */
export function forgettingText(t: Translator['t'], { now, cancels, later }: Forgetting): string {
  return [
    now > 0 && t('app.visitor.forgetting.now', { now }),
    cancels > 0 && t('app.visitor.forgetting.cancels', { cancels }),
    later > 0 && t('app.visitor.forgetting.later', { later }),
  ]
    .filter(Boolean)
    .join(' ');
}

export type Contact = Pick<components['schemas']['AskIn'], 'name' | 'email' | 'note'>;

/** What the form's contact fields say, for the request. */
export function contactOf(data: FormData): Contact {
  const text = (name: string) => String(data.get(name) ?? '').trim();
  return { name: text('name'), email: text('email'), note: text('note') || null };
}
