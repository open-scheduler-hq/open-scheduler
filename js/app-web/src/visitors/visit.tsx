/**
 * `/visit#visit=…` (M10 spec §6.5): a visitor's own page, which the emailed link opens. Before the address is confirmed
 * nothing is booked, the page's button confirms it, and the page shows nothing that was entered, since anyone may have
 * typed the address; afterwards it shows how the booking stands, cancels it, and says what is kept of the visitor and
 * until when, with the way to delete it. Opening the page changes nothing: a mail
 * program that looks into links books nothing.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { dateFormat, type Problem } from '@open-scheduler/core';
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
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
import { canForget, forgettingText, Privacy, Small } from './parts';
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

/** The refusals that another time gets round; a busy server, or too many bookings ahead, it doesn't. */
const OF_THE_TIME: ReadonlySet<string> = new Set(['products.visit_taken', 'products.visit_refused']);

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
  const [forgotten, setForgotten] = useState<{ visit: VisitShown | undefined; later: number } | null>(null);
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
        const done = await unwrap(visitors.POST('/v1/plugins/products/visitors/visit/forget', { body }));
        if (done.stays) reload();
        else setForgotten({ visit, later: done.later });
      } else {
        const path = `/v1/plugins/products/visitors/visit/${what}` as const;
        setAfter({ of: read.data, visit: await unwrap(visitors.POST(path, { body })) });
      }
    } catch (error) {
      const refused = plainly(error, tag).problem;
      // The link or the page went meanwhile: read again, it says so itself.
      if (refused.code !== 'products.visit_gone') setProblem(refused);
      reload();
    } finally {
      setBusy(null);
    }
  }

  if (forgotten) return <Forgotten {...forgotten} />;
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

function Forgotten(props: { visit: VisitShown | undefined; later: number }) {
  const { t } = useI18n();
  const { visit, later } = props;
  if (visit?.state === 'unconfirmed') {
    return (
      <Page card title={t('app.visitor.unasked.deleted')}>
        <p>{t('app.visitor.unasked.deletedText')}</p>
      </Page>
    );
  }
  return (
    <Page card title={t('app.visitor.forgotten.title')}>
      <p>{t('app.visitor.forgotten.text')}</p>
      {later > 0 && <p>{t('app.visitor.forgetting.later', { later })}</p>}
      <BookAgain to={visit?.book ?? null} />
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
  const { t, tag } = useI18n();
  const { visit, busy, problem, onAct } = props;
  const { organization, state } = visit;
  const stands = useRef<HTMLDivElement>(null);
  // The button that was pressed went with what it did, and the focus with it: it goes on where that is said.
  useFocusOn(stands, `${state} ${visit.can_confirm}`);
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
        <Refused problem={problem}>
          {state === 'unconfirmed' && OF_THE_TIME.has(problem.code) && (
            <BookAgain to={visit.book} text={t('app.visitor.visit.otherTime')} />
          )}
        </Refused>
      )}
      {(visit.can_confirm || visit.can_cancel) && (
        <Actions>
          {visit.can_confirm && (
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
      {state === 'unconfirmed' ? (
        <NotYou visit={visit} busy={busy !== null} onForget={() => onAct('forget')} />
      ) : (
        <KeptOfYou visit={visit} busy={busy !== null} onForget={() => onAct('forget')} />
      )}
      <BookAgain to={state === 'unconfirmed' ? null : visit.book} />
    </Page>
  );
}

/** What was refused. The focus goes on there, as a form's does: the button that had it was switched off or is gone. */
function Refused(props: { problem: Problem; children: ReactNode }) {
  const { translator } = useI18n();
  const { problem } = props;
  const said = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each refusal anew, though it says the same
  useEffect(() => said.current?.focus(), [problem]);
  return (
    <Notice ref={said} kind="error" tabIndex={-1}>
      {translator.formatProblem(problem)}
      {props.children}
    </Notice>
  );
}

/** Moves the focus on to `target` when `how` changes, if the button that had it went with what it did. */
function useFocusOn(target: RefObject<HTMLElement | null>, how: string) {
  const before = useRef(how);
  useEffect(() => {
    if (before.current === how) return;
    before.current = how;
    if (document.activeElement === document.body) target.current?.focus();
  }, [target, how]);
}

/** How the booking stands, in a sentence, and what whoever decided wrote. */
function Stands(props: { visit: VisitShown }) {
  const { t, tag } = useI18n();
  const { visit } = props;
  const at = dateFormat(tag, { timeZone: visit.time_zone, dateStyle: 'medium', timeStyle: 'short' });
  let said: ReactNode;
  if (visit.state === 'unconfirmed') {
    said = visit.can_confirm
      ? t('app.visitor.stands.unconfirmed', { until: at.format(new Date(visit.kept_until)) })
      : t('app.visitor.stands.unusable', { organization: visit.organization });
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

interface KeptProps {
  visit: VisitShown;
  busy: boolean;
  onForget(): void;
}

/**
 * Before the address is confirmed: anyone may have typed it, so nothing of what they entered is shown, only that it's
 * there, for how long, and the button that deletes it.
 */
function NotYou(props: KeptProps) {
  const { t, tag } = useI18n();
  const { visit } = props;
  const until = dateFormat(tag, { timeZone: visit.time_zone, dateStyle: 'medium' }).format(new Date(visit.kept_until));
  return (
    <section>
      <Typography variant="h2" sx={{ mb: 1 }}>
        {t('app.visitor.unasked.title')}
      </Typography>
      <p>{t('app.visitor.unasked.text')}</p>
      <Typography component="p" sx={{ mt: 1.5 }}>
        {t('app.visitor.unasked.kept', { until })} <Privacy url={visit.privacy_url} />
      </Typography>
      <Box sx={{ mt: 1.5 }}>
        <ConfirmButton
          label={t('app.visitor.unasked.delete')}
          confirm={t('app.visitor.kept.deleteYes')}
          no={t('app.cancel')}
          question={t('app.visitor.unasked.deleteQuestion')}
          disabled={props.busy}
          onConfirm={props.onForget}
        />
      </Box>
    </section>
  );
}

/** All that is kept of the visitor, until when, and the button that deletes it. */
function KeptOfYou(props: KeptProps) {
  const { t, tag } = useI18n();
  const { visit } = props;
  const { leaving, forgetting } = visit;
  const goes = useRef<HTMLParagraphElement>(null);
  useFocusOn(goes, String(leaving));
  const day = dateFormat(tag, { timeZone: visit.time_zone, dateStyle: 'medium' });
  const facts: [string, string | null][] = [
    ['app.visitor.contact.name', visit.name],
    ['app.visitor.contact.email', visit.email],
    ['app.visitor.kept.note', visit.note],
    ['app.visitor.kept.askedAt', day.format(new Date(visit.asked_at))],
    ['app.visitor.kept.until', leaving ? null : day.format(new Date(visit.kept_until))],
  ];
  return (
    <section>
      <Typography variant="h2" sx={{ mb: 1 }}>
        {t('app.visitor.kept.title')}
      </Typography>
      <Facts>
        {facts.flatMap(([name, value]) =>
          value ? [<dt key={name}>{t(name)}</dt>, <dd key={`${name} value`}>{value}</dd>] : [],
        )}
      </Facts>
      <Typography component="p" variant="body2" sx={{ mt: 1.5, '&:empty': { display: 'none' } }}>
        <Privacy url={visit.privacy_url} />
      </Typography>
      {leaving && (
        <Typography ref={goes} component="p" role="status" tabIndex={-1} sx={{ mt: 1.5, outline: 'none' }}>
          {t('app.visitor.kept.leaving')}
        </Typography>
      )}
      {canForget(visit) && (
        <Typography component="div" sx={{ mt: 1.5 }}>
          <ConfirmButton
            label={t('app.visitor.kept.delete')}
            confirm={t('app.visitor.kept.deleteYes')}
            no={t('app.cancel')}
            question={forgettingText(t, forgetting)}
            disabled={props.busy}
            onConfirm={props.onForget}
          />
        </Typography>
      )}
    </section>
  );
}
