/**
 * `/visit#visit=…` (M10 spec §6.5): a visitor's own page, which the emailed link opens. Before the address is confirmed
 * nothing is booked, and the page's button confirms it; afterwards it shows how the booking stands, cancels it, and
 * says what is kept of the visitor and until when, with the way to delete it. Opening the page changes nothing: a mail
 * program that looks into links books nothing.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { dateFormat, type Problem } from '@open-scheduler/core';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { unwrap } from '../api/problems';
import type { components } from '../api/products-schema';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { PlaceLine } from '../products/equipment/parts';
import { Facts } from '../reads/describe';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { ConfirmButton } from '../ui/confirm-button';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { Quote } from '../ui/quote';
import { CopyField } from '../ui/shown-once';
import { Tag } from '../ui/tag';
import { formatWhen } from '../ui/when';
import { NoPage, Waiting } from './book';
import { useAddressCode } from './codes';
import { Privacy, Small } from './parts';
import { plainly, VisitorWords } from './words';

type VisitShown = components['schemas']['VisitShown'];
type Act = 'confirm' | 'cancel' | 'forget';

const TONES = {
  unconfirmed: 'warning',
  requested: 'warning',
  confirmed: 'success',
  declined: 'error',
  cancelled: undefined,
} as const;

export function Visit() {
  const code = useAddressCode('visit');
  return (
    <VisitorWords>
      {code ? (
        <Opened key={code} code={code} />
      ) : (
        <NoPage title="app.visitor.visit.gone" text="app.visitor.visit.goneText" />
      )}
    </VisitorWords>
  );
}

function Opened(props: { code: string }) {
  const { code } = props;
  const { visitors } = useClients();
  const { tag } = useI18n();
  const read = useApi(
    (signal) => unwrap(visitors.POST('/v1/plugins/products/visitors/visit', { body: { visit: code }, signal })),
    [visitors, code],
  );
  // What an action answered, until the page is read again.
  const [after, setAfter] = useState<{ of: VisitShown | undefined; visit: VisitShown } | null>(null);
  const [busy, setBusy] = useState<Act | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [forgotten, setForgotten] = useState<{ book: string | null } | null>(null);
  const visit = after && after.of === read.data ? after.visit : read.data;

  // Somebody comes back to the tab to see what was decided.
  const { reload } = read;
  useEffect(() => {
    const seen = () => {
      if (document.visibilityState === 'visible') reload();
    };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [reload]);

  async function act(what: Act) {
    if (busy) return;
    setBusy(what);
    setProblem(null);
    const body = { visit: code };
    try {
      if (what === 'forget') {
        await unwrap(visitors.POST('/v1/plugins/products/visitors/visit/forget', { body }));
        setForgotten({ book: visit?.book ?? null });
      } else {
        const path = `/v1/plugins/products/visitors/visit/${what}` as const;
        setAfter({ of: read.data, visit: await unwrap(visitors.POST(path, { body })) });
      }
    } catch (error) {
      setProblem(plainly(error, tag).problem);
      reload();
    } finally {
      setBusy(null);
    }
  }

  if (forgotten) return <Forgotten book={forgotten.book} />;
  if (read.problem?.code === 'products.visit_gone') {
    return <NoPage title="app.visitor.visit.gone" text="app.visitor.visit.goneText" />;
  }
  if (!visit) return <Waiting title="app.visitor.visit.loading" {...read} />;
  return (
    <VisitorWords zone={visit.time_zone}>
      <Shown visit={visit} busy={busy} problem={problem} onAct={(what) => void act(what)} />
    </VisitorWords>
  );
}

function Forgotten(props: { book: string | null }) {
  const { t } = useI18n();
  return (
    <Page card title={t('app.visitor.forgotten.title')}>
      <p>{t('app.visitor.forgotten.text')}</p>
      <BookAgain to={props.book} />
    </Page>
  );
}

function BookAgain(props: { to: string | null; text?: string }) {
  const { t } = useI18n();
  if (!props.to) return null;
  return (
    <div>
      <MuiLink component={Link} to={`/${props.to}`}>
        {props.text ?? t('app.visitor.visit.again')}
      </MuiLink>
    </div>
  );
}

function Shown(props: { visit: VisitShown; busy: Act | null; problem: Problem | null; onAct(what: Act): void }) {
  const { t, translator, tag } = useI18n();
  const { visit, busy, problem, onAct } = props;
  const { organization, state } = visit;
  const stands = useRef<HTMLDivElement>(null);
  // The button that was pressed went with what it did, and the focus with it: it goes on where that is said.
  const before = useRef(state);
  useEffect(() => {
    if (before.current === state) return;
    before.current = state;
    if (document.activeElement === document.body) stands.current?.focus();
  }, [state]);
  const when = formatWhen(visit.start, visit.end, tag, visit.time_zone);
  // Nothing was emailed, so nothing but this address leads back.
  const onlyHere = state !== 'unconfirmed' && !visit.email_confirmed;
  return (
    <Page
      card
      title={visit.item}
      documentTitle={t('app.visitor.visit.title', { item: visit.item })}
      subtitle={t('app.visitor.book.at', { organization })}
    >
      <div>
        <Tag {...(TONES[state] ? { tone: TONES[state] } : {})}>{t(`app.visitor.state.${state}`)}</Tag>
        <Typography component="p" sx={{ mt: 1, fontWeight: 600 }}>
          {when}
        </Typography>
        {visit.amount !== null && Number(visit.amount) > 1 && (
          <Small>{t('app.visitor.visit.amount', { amount: Number(visit.amount) })}</Small>
        )}
        <PlaceLine path={visit.place} />
      </div>
      <Box ref={stands} role="status" tabIndex={-1} sx={{ outline: 'none' }}>
        <Stands visit={visit} />
      </Box>
      {problem && (
        <Notice kind="error">
          {translator.formatProblem(problem)}
          {state === 'unconfirmed' && <BookAgain to={visit.book} text={t('app.visitor.visit.otherTime')} />}
        </Notice>
      )}
      {(state === 'unconfirmed' || visit.can_cancel) && (
        <Actions>
          {state === 'unconfirmed' && (
            <Button
              variant="contained"
              color="primary"
              loading={busy === 'confirm'}
              loadingIndicator={<CircularProgress aria-hidden color="inherit" size={16} />}
              onClick={() => onAct('confirm')}
            >
              {t('app.visitor.visit.confirm')}
            </Button>
          )}
          {visit.can_cancel && (
            <ConfirmButton
              label={t('app.visitor.visit.cancel')}
              confirm={t('app.visitor.visit.cancelYes')}
              disabled={busy !== null}
              onConfirm={() => onAct('cancel')}
            />
          )}
        </Actions>
      )}
      {onlyHere && (
        <Notice kind="warning">
          <Box sx={{ display: 'grid', gap: 1.5 }}>
            {t('app.visitor.visit.onlyHere')}
            <div>
              <CopyField label={t('app.visitor.visit.address')} value={window.location.href} />
            </div>
          </Box>
        </Notice>
      )}
      <KeptOfYou visit={visit} busy={busy !== null} onForget={() => onAct('forget')} />
      <BookAgain to={state === 'unconfirmed' ? null : visit.book} />
    </Page>
  );
}

/** How the booking stands, in a sentence, and what whoever decided wrote. */
function Stands(props: { visit: VisitShown }) {
  const { t, tag } = useI18n();
  const { visit } = props;
  const at = dateFormat(tag, { timeZone: visit.time_zone, dateStyle: 'medium', timeStyle: 'short' });
  let said: ReactNode;
  if (visit.state === 'unconfirmed') {
    said = t('app.visitor.stands.unconfirmed', { until: at.format(new Date(visit.kept_until)) });
  } else if (visit.state === 'requested') {
    const code = visit.email_confirmed ? 'app.visitor.stands.requested' : 'app.visitor.stands.requestedHere';
    said = t(code, { organization: visit.organization });
  } else if (visit.returned) said = t('app.visitor.stands.returned');
  else if (visit.handed_out) {
    const code = visit.overdue ? 'app.visitor.stands.overdue' : 'app.visitor.stands.handedOut';
    said = t(code, { end: at.format(new Date(visit.end)) });
  } else said = t(`app.visitor.stands.${visit.state}`, { organization: visit.organization });
  return (
    <>
      {said}
      {visit.comment && <Quote>{visit.comment}</Quote>}
    </>
  );
}

/** All that is kept of the visitor, until when, and the button that deletes it. */
function KeptOfYou(props: { visit: VisitShown; busy: boolean; onForget(): void }) {
  const { t, tag } = useI18n();
  const { visit } = props;
  const day = dateFormat(tag, { timeZone: visit.time_zone, dateStyle: 'medium' });
  const facts: [string, string][] = [
    ['app.visitor.contact.name', visit.name],
    ['app.visitor.contact.email', visit.email],
    ...(visit.note ? [['app.visitor.kept.note', visit.note] as [string, string]] : []),
    ['app.visitor.kept.askedAt', day.format(new Date(visit.asked_at))],
    ['app.visitor.kept.until', day.format(new Date(visit.kept_until))],
  ];
  return (
    <section>
      <Typography variant="h2" sx={{ mb: 1 }}>
        {t('app.visitor.kept.title')}
      </Typography>
      <Facts>
        {facts.flatMap(([name, value]) => [<dt key={name}>{t(name)}</dt>, <dd key={`${name} value`}>{value}</dd>])}
      </Facts>
      <Typography component="p" variant="body2" sx={{ mt: 1.5, '&:empty': { display: 'none' } }}>
        <Privacy url={visit.privacy_url} />
      </Typography>
      <Typography component="div" sx={{ mt: 1.5 }}>
        {visit.can_forget ? (
          <ConfirmButton
            label={t('app.visitor.kept.delete')}
            confirm={t('app.visitor.kept.deleteYes')}
            no={t('app.cancel')}
            question={t(
              visit.forgetting_cancels ? 'app.visitor.kept.deleteCancels' : 'app.visitor.kept.deleteQuestion',
            )}
            disabled={props.busy}
            onConfirm={props.onForget}
          />
        ) : (
          <Small>{t('app.visitor.kept.notWhileOut')}</Small>
        )}
      </Typography>
    </section>
  );
}
