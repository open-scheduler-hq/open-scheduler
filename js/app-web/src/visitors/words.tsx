/**
 * What the visitors' pages say of a refusal, and in whose time. Nobody signed out gets the plugins' texts, so the app
 * has its own for them, under `app.visitor.words.<code>`; the rules' limits are the library's own sentences.
 */
import type { Messages, Problem, Translator } from '@open-scheduler/core';
import type { ReactNode } from 'react';
import { ApiProblem, problemOf } from '../api/problems';
import type { components } from '../api/products-schema';
import { useI18n, WordsProvider } from '../i18n/provider';
import { type Language, textsIn } from '../i18n/texts';
import { dayRange } from '../ui/when';
import { tidyLength } from './lengths';

type Issue = components['schemas']['FreeIssueOut'];

const PREFIX = 'app.visitor.words.';
const picked = new Map<Language, { from: Messages; words: Messages }>();

/** The refusals' texts by their codes; the same object each time, as `WordsProvider` wants it. */
function visitorWords(language: Language): Messages {
  const from = textsIn(language);
  const found = picked.get(language);
  if (found?.from === from) return found.words;
  const words = Object.fromEntries(
    Object.entries(from)
      .filter(([code]) => code.startsWith(PREFIX))
      .map(([code, text]) => [code.slice(PREFIX.length), text]),
  );
  picked.set(language, { from, words });
  return words;
}

/** Its children say a refusal in a visitor's words, and times in `zone`: the item's, wherever the visitor is. */
export function VisitorWords(props: { zone?: string | undefined; children: ReactNode }) {
  const { language } = useI18n();
  return (
    <WordsProvider messages={visitorWords(language)} timeZone={props.zone}>
      {props.children}
    </WordsProvider>
  );
}

/** What the library only calls a value that isn't valid, by its reason. */
const REASONS: Record<string, string> = {
  not_an_email: 'app.visitor.contact.notAnEmail',
  past: 'app.equipment.find.over',
};
const reasonOf = (params: Record<string, unknown> | undefined) => REASONS[String(params?.reason)];

/** An issue whose day reads as one, and whose lengths are said in the largest units (4 hours, not 240 minutes). */
function inWords(issue: Issue, tag: string): { code: string; params: Issue['params'] } {
  const own = reasonOf(issue.params);
  if (own) return { code: own, params: {} };
  const params = Object.entries(issue.params).map(([name, value]) => {
    if (typeof value !== 'string') return [name, value];
    return [name, name === 'last_day' ? dayRange(value, value, tag) : tidyLength(value)];
  });
  return { code: issue.code, params: Object.fromEntries(params) };
}

/** What each issue says. */
export function issueLines(issues: readonly Issue[], translator: Translator, tag: string): string[] {
  return issues.map((issue) => {
    const { code, params } = inWords(issue, tag);
    return translator.t(code, params);
  });
}

const isIssues = (value: unknown): value is Issue[] => Array.isArray(value) && value.length > 0;

/**
 * A refused request, as a form shows it: what the rules said of the time, each a sentence, in place of "It can't be
 * booked then", and an odd email address or a time that is over said as that.
 */
export function plainly(error: unknown, tag: string): ApiProblem {
  const found = problemOf(error);
  const { problem } = found;
  const issues = problem.params.issues;
  if (problem.code === 'products.visit_refused' && isIssues(issues)) {
    const errors = issues.map((issue) => ({ ...inWords(issue, tag), path: [] }));
    return new ApiProblem({ ...problem, errors }, found.handled);
  }
  if (!problem.errors) return found;
  const errors = problem.errors.map((item) => {
    const own = reasonOf(item.params);
    return own ? { ...item, code: own, params: {} } : item;
  });
  return new ApiProblem({ ...problem, errors } satisfies Problem, found.handled);
}
