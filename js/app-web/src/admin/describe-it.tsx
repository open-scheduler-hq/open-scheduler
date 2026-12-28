/**
 * "Describe it" on "New workspace" (M9 spec §3.1): a description, the
 * workspace's language and "Include a few sample bookings" start an AI setup (`POST /v1/plugins/ai/setup`), which the
 * dialog polls every 2 s, showing where it is. A done setup's document goes through the same steps as a template file
 * (the preview, the parameters, "Check" and "Create"), its summary above, marked as the AI's; "Download" saves the
 * document and "Try again" goes back to the description. A failed one shows its errors at their places and offers
 * what the AI wrote. The setup's id is kept in the tab's `sessionStorage` per organization and person, so a reload
 * resumes it and another person signed in on the tab never sees it; "Stop writing" deletes it, and a setup the
 * server no longer has (pruned), or refuses to show, says so. Closing the dialog only stops the polling: the setup, which
 * may have cost something, goes on, and the dialog shows it when it is opened again. One status line, there
 * from the start, says where the setup is, and each change of phase moves the focus to what replaced the old one: the
 * status line while it runs, the summary's heading when it's done, the failure when it failed, the description when
 * it goes back to the form. Someone who has gone elsewhere in the dialog meanwhile keeps the focus there; the
 * status line or the failure, live regions, tell them.
 */
import Button from '@mui/material/Button';
import LinearProgress from '@mui/material/LinearProgress';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { saveDownload } from '@open-scheduler/elements/plugins';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { AiSetupOut, TemplateWarningOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { LANGUAGES } from '../settings/profile';
import { PartActions } from '../ui/actions';
import { CheckboxField, SelectField, TextAreaField } from '../ui/field';
import { FormPart } from '../ui/form-columns';
import { Hint } from '../ui/hint';
import { Notice } from '../ui/notice';
import { Tag } from '../ui/tag';
import { Found } from './found';
import { useStartForm } from './start-form';
import { StatusLine } from './status-line';
import { inDocument } from './template-paths';

/** How often a running setup is read again, in milliseconds (spec §3.1). */
export const SETUP_POLL = 2000;
/** A setup's turns at most: the first and two repairs (spec §3.3). */
const TURNS = 3;
const MAX_DESCRIPTION = 4000;

interface Draft {
  description: string;
  locale: string;
  samples: boolean;
}

interface Stored extends Draft {
  id: string;
}

/** What a done setup hands to the template flow. */
export interface Written {
  template: Record<string, unknown>;
  /** The workspace's language, as the setup's checks used it: "Create" applies the template in it. */
  locale: string;
  samples: boolean;
  warnings: readonly TemplateWarningOut[];
}

type Phase =
  | { kind: 'form'; notice: Problem | null }
  | { kind: 'running'; id: string; setup: AiSetupOut | null; first: number; trouble: Problem | null }
  | { kind: 'done'; setup: AiSetupOut }
  | { kind: 'failed'; setup: AiSetupOut };

function storageKey(org: string, person: string): string {
  return `open-scheduler.setup.${org}.${person}`;
}

/** The setup the person started in the organization on this tab and hasn't finished with, if any. */
export function storedSetup(org: string, person: string): Stored | null {
  if (!person) return null;
  try {
    const found: unknown = JSON.parse(window.sessionStorage.getItem(storageKey(org, person)) ?? 'null');
    if (!found || typeof found !== 'object') return null;
    const item = found as Partial<Stored>;
    if (typeof item.id !== 'string' || typeof item.description !== 'string') return null;
    return { id: item.id, description: item.description, locale: String(item.locale ?? 'en'), samples: !!item.samples };
  } catch {
    return null;
  }
}

function forget(org: string, person: string) {
  try {
    window.sessionStorage.removeItem(storageKey(org, person));
  } catch {
    // storage off: nothing was kept
  }
}

function keep(org: string, person: string, stored: Stored) {
  try {
    window.sessionStorage.setItem(storageKey(org, person), JSON.stringify(stored));
  } catch {
    // storage off: a reload starts over
  }
}

function download(document: unknown) {
  saveDownload(new Blob([`${JSON.stringify(document, null, 2)}\n`], { type: 'application/json' }), 'template.json');
}

/** The AI's own words about what it wrote. */
const Summary = styled('section')({ display: 'grid', justifyItems: 'start', gap: 8, maxWidth: '40rem' });

export function DescribeIt(props: { org: string; template(written: Written, onCreated: () => void): ReactNode }) {
  const { t, translator, language } = useI18n();
  const { ai } = useClients();
  const person = useSession().session?.user.id ?? '';
  const id = useId();
  const { org } = props;
  const [draft, setDraft] = useState<Draft>(() => {
    const stored = storedSetup(org, person);
    return stored ?? { description: '', locale: language, samples: false };
  });
  const [phase, setPhase] = useState<Phase>(() => {
    const stored = storedSetup(org, person);
    return stored
      ? { kind: 'running', id: stored.id, setup: null, first: 0, trouble: null }
      : { kind: 'form', notice: null };
  });
  const runningId = phase.kind === 'running' ? phase.id : null;
  const root = useRef<HTMLDivElement>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const summary = useRef<HTMLHeadingElement>(null);
  const failure = useRef<HTMLDivElement>(null);
  const shownKind = useRef(phase.kind);

  // A new phase takes the focus (never when first drawn: a resumed setup leaves it where it is), unless the person is in
  // a control elsewhere in the dialog. The body, where the focus falls when what had it goes with the old phase, is no
  // control; the button in the foot that sent the description goes with it too.
  useEffect(() => {
    if (shownKind.current === phase.kind) return;
    shownKind.current = phase.kind;
    const focused = document.activeElement;
    const elsewhere = focused instanceof HTMLElement && focused.tabIndex >= 0 && !root.current?.contains(focused);
    if (elsewhere && !focused.matches('[type="submit"]')) return;
    const target = {
      form: () => root.current?.querySelector<HTMLElement>('textarea'),
      running: () => statusLine.current,
      done: () => summary.current,
      failed: () => failure.current,
    }[phase.kind]();
    target?.focus();
  }, [phase.kind]);
  const firstDelay = phase.kind === 'running' ? phase.first : 0;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `firstDelay` is read once per setup; later reads come every SETUP_POLL
  useEffect(() => {
    if (runningId === null) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const read = async () => {
      try {
        const found = await unwrap(
          ai.GET('/v1/plugins/ai/setup/{setup_id}', {
            params: { path: { setup_id: runningId } },
            signal: controller.signal,
          }),
        );
        if (stopped) return;
        if (found.state === 'done') setPhase({ kind: 'done', setup: found });
        else if (found.state === 'failed') setPhase({ kind: 'failed', setup: found });
        else {
          setPhase({ kind: 'running', id: runningId, setup: found, first: SETUP_POLL, trouble: null });
          timer = setTimeout(() => void read(), SETUP_POLL);
        }
      } catch (error) {
        if (stopped) return;
        const found = problemOf(error);
        const status = found.problem.status ?? 0;
        const notice = found.handled ? null : found.problem;
        if (status >= 400 && status < 500) {
          // Gone (pruned), or refused (no longer an admin): it ends here, saying why.
          forget(org, person);
          setPhase({ kind: 'form', notice });
          return;
        }
        // The server or the network failing: say so, and try again.
        setPhase((now) => (now.kind === 'running' && now.id === runningId ? { ...now, trouble: notice } : now));
        timer = setTimeout(() => void read(), SETUP_POLL);
      }
    };
    timer = setTimeout(() => void read(), firstDelay);
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [ai, org, person, runningId]);

  const start = async (data: FormData) => {
    const next: Draft = {
      description: String(data.get('description') ?? '').trim(),
      locale: String(data.get('locale') ?? 'en'),
      samples: data.get('samples') === 'on',
    };
    setDraft(next);
    const made = await unwrap(ai.POST('/v1/plugins/ai/setup', { body: next }));
    keep(org, person, { ...next, id: made.id });
    setPhase({ kind: 'running', id: made.id, setup: null, first: SETUP_POLL, trouble: null });
  };

  const cancel = async (setupId: string) => {
    forget(org, person);
    setPhase({ kind: 'form', notice: null });
    try {
      await unwrap(ai.DELETE('/v1/plugins/ai/setup/{setup_id}', { params: { path: { setup_id: setupId } } }));
    } catch {
      // gone already, or pruned: nothing is left to cancel
    }
  };

  const again = (setupId: string) => void cancel(setupId);

  // While the AI writes, and when it couldn't, there is nothing to send; what it wrote sends the template's own fields.
  useStartForm(
    phase.kind === 'done' ? null : { submit: phase.kind === 'form' ? t('app.describeIt.write') : null, send: start },
  );

  let status = '';
  let body: ReactNode;
  if (phase.kind === 'running') {
    const state = phase.setup?.state ?? 'queued';
    const turn = phase.setup?.turn ?? 1;
    status =
      state === 'repairing'
        ? t('app.describeIt.state.repairing', { turn, turns: TURNS })
        : t(`app.describeIt.state.${state}`);
    body = (
      <>
        {phase.trouble && <Notice kind="error">{translator.formatProblem(phase.trouble)}</Notice>}
        <LinearProgress aria-hidden="true" />
        <Hint>{t('app.describeIt.goesOn')}</Hint>
        <PartActions>
          <Button onClick={() => void cancel(phase.id)}>{t('app.describeIt.cancel')}</Button>
        </PartActions>
      </>
    );
  } else if (phase.kind === 'done') {
    const { setup } = phase;
    const template = setup.template ?? {};
    status = t('app.describeIt.state.done');
    body = (
      <>
        <Summary aria-labelledby={`${id}-summary`}>
          <Typography variant="h3" id={`${id}-summary`} ref={summary} tabIndex={-1}>
            {t('app.describeIt.summary')}
          </Typography>
          <Tag tone="primary">{t('app.describeIt.writtenByAi')}</Tag>
          <Typography sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{setup.summary}</Typography>
        </Summary>
        <PartActions>
          <Button onClick={() => download(template)}>{t('app.describeIt.download')}</Button>
          <Button onClick={() => again(setup.id)}>{t('app.describeIt.tryAgain')}</Button>
        </PartActions>
        {props.template(
          {
            template,
            locale: draft.locale,
            samples: draft.samples,
            warnings: (setup.warnings ?? []) as unknown as TemplateWarningOut[],
          },
          () => forget(org, person),
        )}
      </>
    );
  } else if (phase.kind === 'failed') {
    const { setup } = phase;
    body = (
      <>
        <Notice kind="error" ref={failure} tabIndex={-1}>
          {t('app.describeIt.failed')}
        </Notice>
        <Found>
          {(setup.errors ?? []).map((item) => {
            const code = String(item.code ?? '');
            const path = (Array.isArray(item.path) ? item.path : []) as (string | number)[];
            const params = (item.params ?? {}) as Record<string, unknown>;
            const text = translator.t(code, params, path);
            const where = inDocument(path);
            return (
              <li key={JSON.stringify([code, path, params])}>
                {where ? t('app.adminWorkspaces.atPath', { where: where.join('.'), text }) : text}
              </li>
            );
          })}
        </Found>
        <PartActions>
          {setup.template_draft && (
            <Button onClick={() => download(setup.template_draft)}>{t('app.describeIt.downloadDraft')}</Button>
          )}
          <Button onClick={() => again(setup.id)}>{t('app.describeIt.tryAgain')}</Button>
        </PartActions>
      </>
    );
  } else {
    body = (
      <>
        {phase.notice && <Notice kind="error">{translator.formatProblem(phase.notice)}</Notice>}
        <TextAreaField
          name="description"
          label={t('app.describeIt.description')}
          hint={t('app.describeIt.descriptionHint')}
          defaultValue={draft.description}
          rows={6}
          maxLength={MAX_DESCRIPTION}
          required
        />
        <SelectField
          name="locale"
          label={t('app.describeIt.language')}
          defaultValue={LANGUAGES.some((item) => item.value === draft.locale) ? draft.locale : 'en'}
          options={LANGUAGES}
        />
        <CheckboxField name="samples" label={t('app.describeIt.samples')} defaultChecked={draft.samples} />
      </>
    );
  }

  return (
    <div ref={root}>
      <StatusLine ref={statusLine}>{status}</StatusLine>
      <FormPart>{body}</FormPart>
    </div>
  );
}
