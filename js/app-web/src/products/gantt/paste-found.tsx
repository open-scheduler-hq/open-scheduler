/**
 * What a paste would do, in its dialog (M12 spec §5.1): a table of the tasks it would add, or of the cells it would
 * write, and what can't be taken over, with where it stands and why.
 */
import Box from '@mui/material/Box';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { ReactNode } from 'react';
import { NARROW_PX } from '../../shell/narrow';
import { Hint } from '../../ui/hint';
import { ListCell, ListRow, ListTable } from '../../ui/table';
import type { Settings } from './data';
import type { IntoCells } from './paste-cells';
import { cellText, type Left, type NewTask, type Unread, valueText } from './paste-make';
import type { Moved } from './paste-stands';
import type { Key } from './rows';
import { columnLabel } from './view-words';
import type { Words } from './words';

/** As many lines as are shown of what will be there, and of what won't. */
const [MOST_FOUND, MOST_UNREAD] = [50, 20];
/** From this depth on, a task stands no further in. */
const DEEPEST = 6;

/** Scrolls by itself, both ways, under its header; the names stay in view beside what is scrolled to. */
const Preview = styled(ListTable)({
  maxHeight: 'min(20rem, 45vh)',
  overflow: 'auto',
  [`@container (min-width: ${NARROW_PX}px)`]: {
    '& table': { borderCollapse: 'separate' },
    '& :is(th, td)': { padding: '6px 12px', verticalAlign: 'top', whiteSpace: 'nowrap' },
    '& tbody :is(th, td)': { maxWidth: '18rem', overflow: 'hidden', textOverflow: 'ellipsis' },
    '& :is(thead th, tr > :first-of-type)': {
      position: 'sticky',
      top: 0,
      zIndex: 2,
      backgroundColor: 'var(--mui-palette-background-paper)',
    },
    '& tr > :first-of-type': { left: 0 },
    '& tbody tr > :first-of-type': { top: 'auto', zIndex: 1 },
    '& thead tr > :first-of-type': { zIndex: 3 },
  },
});

/** A table with the names first, whose lines may have a sentence under the name. */
function Lines(props: {
  words: Words;
  label: string;
  columns: readonly string[];
  lines: readonly {
    key: string;
    name: string;
    level?: number;
    group?: boolean;
    cells: readonly string[];
    error?: string | undefined;
  }[];
}) {
  const [first = '', ...columns] = props.columns;
  return (
    <Preview label={props.label} columns={props.columns} scrolls={props.words.t('app.gantt.paste.scrolls')}>
      {props.lines.map(({ key, name, level = 0, group = false, cells, error }) => {
        const pl = Math.min(level, DEEPEST) * 2;
        return (
          <ListRow key={key}>
            <ListCell label={first} rowHeader title={name}>
              <Box
                sx={{
                  pl,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  fontWeight: group ? 600 : 400,
                  ...(error && { color: 'error.main' }),
                }}
              >
                {name}
              </Box>
              {error && (
                <Box data-refused="" sx={{ pl, color: 'error.main', fontWeight: 400, whiteSpace: 'normal' }}>
                  {error}
                </Box>
              )}
            </ListCell>
            {columns.map((column, n) => (
              <ListCell key={column} label={column} {...((cells[n] ?? '').length > 30 && { title: cells[n] })}>
                {cells[n]}
              </ListCell>
            ))}
          </ListRow>
        );
      })}
    </Preview>
  );
}

const More = ({ words, count }: { words: Words; count: number }) =>
  count > 0 && <Hint>{words.t('app.gantt.paste.andMore', { count })}</Hint>;

/** The tasks that would be added. `refused`: what the server said of one, by its place. */
export function FoundTasks(props: {
  words: Words;
  settings: Settings;
  tasks: readonly NewTask[];
  columns: readonly Key[];
  /** Where those will be that can't be at their dates. */
  stands: Moved['stands'];
  refused: ReadonlyMap<number, string>;
}) {
  const { words, settings, tasks, stands, refused } = props;
  const cellOf = (task: NewTask, n: number, key: Key): string => {
    const text = cellText(words, settings, task, key);
    const stand = stands.get(n);
    if (stand === undefined || (key !== 'start' && key !== 'end')) return text;
    if (stand === null) return key === 'start' ? words.t('app.gantt.paste.byLinks') : '';
    return words.t('app.gantt.paste.change', { before: text, after: valueText(words, settings, key, stand[key]) });
  };
  const columns = props.columns.filter((key) => key !== 'name');
  const shown = tasks.flatMap((task, n) => (n < MOST_FOUND || refused.has(n) ? [{ task, n }] : []));
  return (
    <>
      <Lines
        words={words}
        label={words.t('app.gantt.paste.added.label')}
        columns={['name' as const, ...columns].map((key) => columnLabel(words.t, key, settings.fields))}
        lines={shown.map(({ task, n }) => ({
          key: String(n),
          name: task.name,
          level: task.level,
          group: task.group,
          cells: columns.map((key) => cellOf(task, n, key)),
          error: refused.get(n),
        }))}
      />
      <More words={words} count={tasks.length - shown.length} />
    </>
  );
}

/** The cells that would be written, each with what is in it now. */
export function FoundCells(props: {
  words: Words;
  settings: Settings;
  into: IntoCells;
  refused: ReadonlyMap<number, string>;
}) {
  const { words, settings, into, refused } = props;
  const columns = into.columns.filter((key) => into.rows.some(({ cells }) => cells.some((cell) => cell.key === key)));
  const shown = into.rows.flatMap((row, n) => (n < MOST_FOUND || refused.has(n) ? [{ ...row, n }] : []));
  return (
    <>
      <Lines
        words={words}
        label={words.t('app.gantt.paste.cells.label')}
        columns={['name' as const, ...columns].map((key) => columnLabel(words.t, key, settings.fields))}
        lines={shown.map(({ task, cells, n }) => ({
          key: task.id,
          name: task.name,
          cells: columns.map((key) => {
            const cell = cells.find((each) => each.key === key);
            if (!cell) return '';
            return cell.before === '' ? cell.after : words.t('app.gantt.paste.change', { ...cell });
          }),
          error: refused.get(n),
        }))}
      />
      <More words={words} count={into.rows.length - shown.length} />
    </>
  );
}

/** Why something isn't taken over, in a few words. */
export function whyNot({ t }: Pick<Words, 't'>, { why, text, name }: Pick<Unread, 'why' | 'text' | 'name'>): string {
  if (why === 'name' && text === '') return t('app.gantt.paste.why.names');
  return t(`app.gantt.paste.why.${why}`, { count: Number(text) || 0, name });
}

const cut = (text: string): string => (text.length > 80 ? `${text.slice(0, 80)}…` : text);

export function NotTaken(props: { words: Words; settings: Settings; unread: readonly Unread[]; hint: string }) {
  const { words, settings, unread } = props;
  const { t } = words;
  if (unread.length === 0) return null;
  const rowOf = ({ row, name }: Unread) => {
    if (row === null) return t('app.gantt.paste.everyRow');
    return name === null ? String(row) : t('app.gantt.paste.rowOf', { row: String(row), name });
  };
  const [row, column, text, why] = (['row', 'column', 'text', 'why'] as const).map((key) =>
    t(`app.gantt.paste.${key}`),
  );
  const columns = [row, column, text, why] as string[];
  const title = t('app.gantt.paste.unread');
  return (
    <Part title={title} hint={props.hint}>
      <ListTable label={title} columns={columns}>
        {unread.slice(0, MOST_UNREAD).map((each, n) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a list that is only ever drawn anew.
          <ListRow key={n}>
            <ListCell label={columns[0] ?? ''} rowHeader>
              {rowOf(each)}
            </ListCell>
            <ListCell label={columns[1] ?? ''}>
              {each.column === null ? '' : columnLabel(t, each.column, settings.fields)}
            </ListCell>
            <ListCell label={columns[2] ?? ''}>
              {each.why === 'norow' || each.why === 'room' ? '' : cut(each.text)}
            </ListCell>
            <ListCell label={columns[3] ?? ''}>{whyNot(words, each)}</ListCell>
          </ListRow>
        ))}
      </ListTable>
      <More words={words} count={unread.length - MOST_UNREAD} />
    </Part>
  );
}

/** What of another plan has no place here, once each. */
export function LeftOut({ words, left }: { words: Words; left: readonly Left[] }) {
  const { t, tag } = words;
  if (left.length === 0) return null;
  const listed = new Intl.ListFormat(tag, { type: 'unit', style: 'short' });
  const nameOf = (each: NonNullable<Left['missing']>[number]) => {
    const name = t(`app.gantt.history.field.${each}`);
    return each === 'milestone_at' ? `${name} ${t('app.gantt.history.at.start')}` : name;
  };
  const named = ({ missing = [] }: Left) => listed.format(missing.map(nameOf));
  return (
    <Part title={t('app.gantt.paste.unread')}>
      <Box component="ul" sx={{ m: 0, pl: 2.5, display: 'grid', gap: 0.5, overflowWrap: 'anywhere' }}>
        {left.map((each) => (
          <li key={JSON.stringify([each.why, each.name, each.of])}>
            {t(`app.gantt.paste.left.${each.why}`, {
              name: each.name,
              of: each.of,
              count: each.count,
              missing: named(each),
            })}
          </li>
        ))}
      </Box>
    </Part>
  );
}

function Part(props: { title: string; hint?: string; children: ReactNode }) {
  return (
    <Box component="section" sx={{ display: 'grid', gap: 1, minWidth: 0, '& > *': { minWidth: 0 } }}>
      <Typography variant="h3">{props.title}</Typography>
      {props.hint && <Hint>{props.hint}</Hint>}
      {props.children}
    </Box>
  );
}
