/** A section of Leave's Settings, and what it says after a save: "Saved." or what the server refused. */
import type { Problem } from '@open-scheduler/core';
import { type ReactNode, type RefObject, useId, useRef, useState } from 'react';
import { useFocusLater } from '../../admin/list';
import { problemOf } from '../../api/problems';
import { useI18n } from '../../i18n/provider';
import type { LeaveData } from './data';

export interface SectionProps {
  workspace: string;
  data: LeaveData;
  /** Read Leave's types and allowances again. */
  reload(): void;
}

/** A section's "Saved.": what it says, and the line that takes the focus when it does. */
export interface SectionStatus {
  note: string | null;
  line: RefObject<HTMLParagraphElement | null>;
  /** `focus`: move there, since what had the focus went away with the form. */
  say(note: string | null, focus?: boolean): void;
  refusal: Problem | null;
  alert: RefObject<HTMLParagraphElement | null>;
  /** Says what the server refused, above a form that starts over with what is stored (`round`, for its key). */
  refuse(error: unknown): void;
  round: number;
}

export function useStatus(): SectionStatus {
  const [note, setNote] = useState<string | null>(null);
  const line = useRef<HTMLParagraphElement>(null);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const [round, setRound] = useState(0);
  const alert = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  return {
    note,
    line,
    refusal,
    alert,
    round,
    refuse(error) {
      const found = problemOf(error);
      if (found.handled) return;
      setNote(null);
      setRefusal(found.problem);
      setRound((value) => value + 1);
      later(() => alert.current?.focus());
    },
    say(next, focus = false) {
      setRefusal(null);
      setNote(next);
      if (focus) later(() => line.current?.focus());
    },
  };
}

export function Section(props: { title: string; status: SectionStatus; children: ReactNode }) {
  const { translator } = useI18n();
  const id = useId();
  return (
    <section aria-labelledby={id} className="leave-settings">
      <h2 id={id}>{props.title}</h2>
      <p className="list-note" role="status" tabIndex={-1} ref={props.status.line}>
        {props.status.note}
      </p>
      {props.status.refusal && (
        <p className="field-error" role="alert" tabIndex={-1} ref={props.status.alert}>
          {translator.formatProblem(props.status.refusal)}
        </p>
      )}
      {props.children}
    </section>
  );
}
