/**
 * What more than one of Planning's pages and dialogs is made of: two fields side by side, the lists that narrow a
 * page, a name behind its colour, and what a dry run says of a form before it is sent.
 */
import ErrorOutlineOutlined from '@mui/icons-material/ErrorOutlineOutlined';
import WarningAmberOutlined from '@mui/icons-material/WarningAmberOutlined';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import { styled } from '@mui/material/styles';
import type { ReactNode } from 'react';
import { useI18n } from '../../i18n/provider';
import type { ProjectStatus } from './data';

/** Fields side by side while they fit, under each other in a narrow window. */
export const Pair = styled('div')({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(9rem, 100%), 1fr))',
  alignItems: 'start',
  gap: '18px 12px',
});

/** Allocations under each other in one cell or line, without bullets. */
export const Plain = styled('ul')({ display: 'grid', gap: 4, margin: 0, padding: 0, listStyle: 'none' });

/** The lists over a page's content that narrow what it shows. */
export const Filters = styled('div')(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  // A list with a hint under it stands beside one without.
  alignItems: 'flex-start',
  gap: 12,
  marginBottom: 16,
  '& > .field': { flex: '0 1 14rem', minWidth: 'min(9rem, 100%)' },
  [theme.breakpoints.down('sm')]: { '& > .field': { flexGrow: 1 } },
}));

/** A project's or a client's name behind its colour; the name says it all, so the colour is only seen. */
export function Coloured(props: { color: string | null; children: ReactNode }) {
  return (
    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
      {props.color && (
        <Box
          component="span"
          aria-hidden="true"
          // A colour of the person's own, which may be the page's: an edge keeps it seen.
          sx={{
            flex: 'none',
            width: 12,
            height: 12,
            borderRadius: '4px',
            border: '1px solid',
            borderColor: 'control.border',
          }}
          style={{ backgroundColor: props.color }}
        />
      )}
      <Box component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        {props.children}
      </Box>
    </Box>
  );
}

/** A word on a tint of its colour, as the bookings' own states are (`StatusChip`); without a tone, on grey. */
export function Tag(props: { tone?: 'success' | 'warning' | 'primary'; children: string }) {
  const { tone } = props;
  return (
    <Chip
      size="small"
      label={props.children}
      sx={(theme) => {
        const { palette } = theme.vars ?? theme;
        return tone
          ? {
              backgroundColor: `color-mix(in srgb, ${palette[tone].main} 14%, transparent)`,
              color: `color-mix(in srgb, ${palette[tone].main} 65%, ${palette.text.primary})`,
            }
          : {};
      }}
    />
  );
}

/** Whether a project is tentative, active or done. */
export function ProjectState(props: { status: ProjectStatus }) {
  const { t } = useI18n();
  const { status } = props;
  const tones = { tentative: { tone: 'warning' }, active: { tone: 'success' }, done: {} } as const;
  return <Tag {...tones[status]}>{t(`app.planning.shared.status.${status}`)}</Tag>;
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
    backgroundColor: palette.background.side,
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
