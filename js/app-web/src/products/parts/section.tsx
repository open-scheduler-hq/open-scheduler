/** A section of a product's settings, and what it says after a save: "Saved." or what the server refused. */
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { type ReactNode, type RefObject, useId, useRef, useState } from 'react';
import { useFocusLater } from '../../admin/list';
import { StatusLine } from '../../admin/status-line';
import { problemOf } from '../../api/problems';
import { useI18n } from '../../i18n/provider';
import { Notice } from '../../ui/notice';

/** A section's "Saved.": what it says, and the line that takes the focus when it does. */
export interface SectionStatus {
  note: string | null;
  line: RefObject<HTMLParagraphElement | null>;
  /** `focus`: move there, since what had the focus went away with the form. */
  say(note: string | null, focus?: boolean): void;
  refusal: Problem | null;
  alert: RefObject<HTMLDivElement | null>;
  /** Says what the server refused, above a form that starts over with what is stored (`round`, for its key). */
  refuse(error: unknown): void;
  round: number;
}

export function useStatus(): SectionStatus {
  const [note, setNote] = useState<string | null>(null);
  const line = useRef<HTMLParagraphElement>(null);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const [round, setRound] = useState(0);
  const alert = useRef<HTMLDivElement>(null);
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

const Block = styled('section')({ marginBottom: 32, '& > .section-refusal': { marginBottom: 12 } });

export function Section(props: { title: string; status: SectionStatus; children: ReactNode }) {
  const { translator } = useI18n();
  const id = useId();
  return (
    <Block aria-labelledby={id}>
      <Typography variant="h2" id={id} sx={{ mb: 1.5 }}>
        {props.title}
      </Typography>
      <StatusLine ref={props.status.line}>{props.status.note}</StatusLine>
      {props.status.refusal && (
        <Notice kind="error" className="section-refusal" tabIndex={-1} ref={props.status.alert}>
          {translator.formatProblem(props.status.refusal)}
        </Notice>
      )}
      {props.children}
    </Block>
  );
}
