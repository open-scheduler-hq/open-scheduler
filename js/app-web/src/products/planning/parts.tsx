/**
 * What more than one of Planning's pages and dialogs is made of: a project's state, and what a dry run says of a form
 * before it is sent.
 */
import ErrorOutlineOutlined from '@mui/icons-material/ErrorOutlineOutlined';
import WarningAmberOutlined from '@mui/icons-material/WarningAmberOutlined';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import { styled } from '@mui/material/styles';
import type { Problem } from '@open-scheduler/core';
import { useI18n } from '../../i18n/provider';
import { Notice } from '../../ui/notice';
import { Tag } from '../../ui/tag';
import type { PlanningProject } from './data';

/** Allocations under each other in one cell or line, without bullets. */
export const Plain = styled('ul')({ display: 'grid', gap: 4, margin: 0, padding: 0, listStyle: 'none' });

/** Whether a project is tentative, active or done; an archived one is that, whatever it was before. */
export function ProjectState(props: { project: Pick<PlanningProject, 'status' | 'archived'> }) {
  const { t } = useI18n();
  const { status, archived } = props.project;
  if (archived) return <Tag>{t('app.planning.shared.status.archived')}</Tag>;
  const tones = { tentative: { tone: 'warning' }, active: { tone: 'success' }, done: {} } as const;
  return <Tag {...tones[status]}>{t(`app.planning.shared.status.${status}`)}</Tag>;
}

/** Why there is no "New allocation" yet: the people to plan couldn't be read. */
export function PeopleFailed(props: { problem: Problem; reload(): void }) {
  const { t, translator } = useI18n();
  return (
    <Notice
      kind="error"
      action={
        <Button size="small" variant="text" onClick={props.reload}>
          {t('app.retry')}
        </Button>
      }
    >
      {t('app.planning.schedule.peopleFailed')} {translator.formatProblem(props.problem)}
    </Notice>
  );
}

export interface CheckLine {
  text: string;
  tone: 'info' | 'warning' | 'error';
}

const Said = styled('div')(({ theme }) => {
  const { palette } = theme.vars ?? theme;
  return {
    position: 'relative',
    display: 'grid',
    alignContent: 'start',
    gap: 4,
    // Two lines' room from the start: the buttons under it stay where they are when the first answer comes.
    minHeight: 66,
    padding: '10px 14px',
    borderRadius: 10,
    // As leave's own answer in its form.
    backgroundColor: palette.action.hover,
    overflowWrap: 'anywhere',
    '& > p': { display: 'flex', alignItems: 'flex-start', gap: 8, margin: 0 },
    '& > p > svg': { flex: 'none', fontSize: 18, marginTop: 2 },
    '& > [data-tone="waiting"]': { color: palette.text.secondary },
    '& > [data-tone="warning"]': { color: palette.warning.main },
    '& > [data-tone="error"]': { color: palette.error.main },
    '& > .planning-check-busy': { position: 'absolute', top: 12, insetInlineEnd: 12, color: palette.text.secondary },
    // Nothing to say: only its room.
    '&:empty': { backgroundColor: 'transparent' },
  };
});

const ICONS = { info: null, warning: WarningAmberOutlined, error: ErrorOutlineOutlined } as const;

/**
 * What a dry run says of the form, read out when there is a pause. `waiting` ("Checking…") stands only until the first
 * answer: checked again, what it said stays, marked busy, so the buttons under it don't move with each pause in typing.
 */
export function CheckLines(props: {
  /** Of an allocation or a swap: whether there was an answer yet is all it's asked here. */
  check: { checking: boolean; answer: unknown; problem: unknown };
  waiting: string;
  lines: readonly CheckLine[];
}) {
  const { check, lines } = props;
  const { checking } = check;
  const first = check.answer === null && check.problem === null;
  return (
    <Said className="planning-check" role="status" aria-busy={checking || undefined}>
      {checking && first && lines.length === 0 && (
        <p data-tone="waiting">
          <span>{props.waiting}</span>
        </p>
      )}
      {lines.map((line, index) => {
        const Icon = ICONS[line.tone];
        return (
          // A text may come twice (two warnings alike): its place keeps it apart.
          // biome-ignore lint/suspicious/noArrayIndexKey: the lines are drawn anew with each answer.
          <p key={`${index}-${line.text}`} data-tone={line.tone}>
            {Icon && <Icon aria-hidden="true" />}
            <span className="planning-check-line">{line.text}</span>
          </p>
        );
      })}
      {checking && lines.length > 0 && (
        <CircularProgress className="planning-check-busy" size={14} color="inherit" aria-hidden="true" />
      )}
    </Said>
  );
}
