/**
 * An admin list: a table that turns into cards when the list itself is narrow (the admin layout's navigation takes room
 * beside it), a row's actions, and where the focus goes when a row leaves.
 */
import Box from '@mui/material/Box';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import {
  Children,
  type ComponentProps,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useI18n } from '../i18n/provider';
import { ConfirmButton } from '../ui/confirm-button';
import { Empty } from '../ui/empty';
import { MenuButton } from '../ui/menu-button';
import { Notice } from '../ui/notice';
import { isNothing, ListCell, ListRow, ListTable } from '../ui/table';

export interface Column<T> {
  key: string;
  label: string;
  /** The least width of its cells, for words that belong beside each other: a role and where it's given, a date. */
  room?: string;
  cell(row: T): ReactNode;
}

/**
 * A column is as wide as its longest word: a text breaks between words, and a long word of a header, hyphenated in the
 * page's language, between syllables ("Organisa-tionen"). A cell's isn't: many hold a name or a domain, where a hyphen
 * would look like a part of it. With `anywhere`, the browser made room for a column by breaking the words of the one
 * beside it ("Passwo/rd"). What has no word to break at (a URL, an email address) says so itself.
 */
const Listing = styled(ListTable)({
  margin: '16px 0',
  '& :is(th, td)': { overflowWrap: 'break-word' },
  '& thead th': { hyphens: 'auto', hyphenateLimitChars: '12 5 5' },
});

export function AdminList<T>(props: {
  rows: readonly T[];
  columns: readonly Column<T>[];
  rowKey(row: T): string;
  actions?(row: T): ReactNode;
  /** What a row says that is a heading over those after it: one cell over all columns; undefined for any other row. */
  heading?(row: T): ReactNode | undefined;
  empty: string;
  /** The button for a list with nothing in it, under `empty` (ui/add-button.tsx). */
  start?: ReactNode;
  /** What the list is, for those who hear it (the section's heading shows it to the rest). */
  caption: string;
}) {
  const { t } = useI18n();
  if (props.rows.length === 0) {
    return (
      <Box sx={{ my: 2 }}>
        <Empty title={props.empty} action={props.start} />
      </Box>
    );
  }
  const actions = t('app.admin.actions');
  const columns = [
    ...props.columns.map((column) => column.label),
    ...(props.actions ? [{ label: actions, hidden: true }] : []),
  ];
  return (
    <Listing label={props.caption} columns={columns}>
      {props.rows.map((row) => {
        const key = props.rowKey(row);
        const heading = props.heading?.(row);
        if (heading !== undefined) {
          return (
            <ListRow key={key} rowKey={key}>
              <ListCell span={columns.length}>{heading}</ListCell>
            </ListRow>
          );
        }
        return (
          <ListRow key={key} rowKey={key}>
            {props.columns.map((column) => {
              const cell = column.cell(row);
              return (
                <ListCell key={column.key} label={column.label}>
                  {column.room && !isNothing(cell) ? <Box sx={{ minWidth: column.room }}>{cell}</Box> : cell}
                </ListCell>
              );
            })}
            {props.actions && (
              <ListCell label={actions} actions>
                {props.actions(row)}
              </ListCell>
            )}
          </ListRow>
        );
      })}
    </Listing>
  );
}

/** What stands above a list or a form: a notice, what there is to know. */
export const Lead = styled('div')({
  display: 'grid',
  justifyItems: 'start',
  gap: 12,
  marginBottom: 24,
  '&:empty': { display: 'none' },
});

/** Over a list that was cut: some of its rows don't show. Not while the list can't be read: then none do. */
export function CutNotice(props: { cut: boolean | undefined; problem: Problem | null }) {
  const { t } = useI18n();
  if (!props.cut || props.problem) return null;
  return <Notice kind="warning">{t('app.admin.catalogCut')}</Notice>;
}

/** Why a row's action was refused, under its buttons; it comes into view, as the row may stand at the window's foot. */
export function RowRefusal(props: { children: ReactNode }) {
  const id = useId(); // what has one keeps clear of the bars (`shell/frame.tsx`)
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    line.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  return (
    <Typography
      ref={line}
      id={id}
      role="alert"
      variant="body2"
      sx={{ mt: 0.75, color: 'error.main', whiteSpace: 'normal' }}
    >
      {props.children}
    </Typography>
  );
}

/** What a menu takes over from an action's button; the buttons' handlers need nothing of the click itself. */
interface ActionProps {
  onClick?(): void;
  disabled?: boolean;
  'aria-label'?: string;
  'data-action'?: string;
  children?: ReactNode;
}

/** An action of a row's menu that asks first, in the menu: the answers take its place, as `ConfirmButton`'s do. */
export function ConfirmEntry(
  props: ComponentProps<typeof ConfirmButton> & {
    /** Why it can't be done now, known before it's asked: said in place of the question, with nothing to confirm. */
    blocked?: string | undefined;
    close(): void;
  },
) {
  // What a menu gives its entries (the focus when it opens on them) goes on to the one shown.
  const { label, confirm, blocked, no, disabled = false, onConfirm, close, ...rest } = props;
  const { question: asked, ...entry } = rest;
  const question = blocked ?? asked;
  const { t } = useI18n();
  const id = useId();
  const [asking, setAsking] = useState(false);
  const item = useRef<HTMLLIElement>(null);
  const kept = useRef(false);
  useEffect(() => {
    if (asking || !kept.current) return;
    kept.current = false;
    item.current?.focus();
  }, [asking]);
  if (!asking) {
    return (
      <MenuItem {...entry} ref={item} disabled={disabled} onClick={() => setAsking(true)}>
        {label}
      </MenuItem>
    );
  }
  return (
    <>
      {question && (
        <Typography
          component="li"
          role="presentation"
          id={id}
          variant="body2"
          sx={{ px: 1.25, py: 0.75, maxWidth: '20rem', color: 'text.secondary' }}
        >
          {question}
        </Typography>
      )}
      {blocked === undefined && (
        <MenuItem
          // The question replaces the entry that had the focus.
          autoFocus
          aria-describedby={question ? id : undefined}
          sx={{ color: 'error.main', fontWeight: 550 }}
          onClick={() => {
            close();
            onConfirm();
          }}
        >
          {confirm}
        </MenuItem>
      )}
      <MenuItem
        autoFocus={blocked !== undefined}
        aria-describedby={blocked === undefined ? undefined : id}
        onClick={() => {
          kept.current = true;
          setAsking(false);
        }}
      >
        {no ?? t('app.keep')}
      </MenuItem>
    </>
  );
}

const asks = (item: ReactNode): item is ReactElement<ComponentProps<typeof ConfirmButton>> =>
  isValidElement(item) && item.type === ConfirmButton;

/** `item`, an action's button or a `ConfirmButton`, as an entry of a row's menu. */
function entryOf(item: ReactNode, index: number, close: () => void): ReactNode {
  if (asks(item)) return <ConfirmEntry key={item.key ?? index} {...item.props} close={close} />;
  if (!isValidElement<ActionProps>(item)) return item;
  const { onClick, disabled = false, children } = item.props;
  return (
    <MenuItem
      key={item.key ?? index}
      disabled={disabled}
      aria-label={item.props['aria-label']}
      data-action={item.props['data-action']}
      onClick={() => {
        close();
        onClick?.();
      }}
    >
      {children}
    </MenuItem>
  );
}

/** A list with room for the row's buttons beside each other: its own width counts, not the window's (ui/table.tsx). */
const ROOMY = '@container (min-width: 900px)';

/**
 * A row's actions, each a button or a `ConfirmButton`: two side by side, more as the entries of a menu (`name`: the
 * row's, for the menu's button). `menu`: a menu also for two, where other rows of the list have more.
 */
export function RowActions(props: { name?: string; menu?: boolean; children: ReactNode }) {
  const { t } = useI18n();
  const items = Children.toArray(props.children);
  if (items.length <= 2 && !props.menu) {
    return (
      <Stack
        component="span"
        direction="row"
        useFlexGap
        // Where the table has the room, one line: a wrapped pair makes each row twice as high.
        sx={{ display: 'inline-flex', flexWrap: 'wrap', gap: 1, [ROOMY]: { flexWrap: 'nowrap' } }}
      >
        {items}
      </Stack>
    );
  }
  return (
    <MenuButton
      label={t('app.admin.actions')}
      ariaLabel={props.name ? t('app.admin.actionsFor', { name: props.name }) : undefined}
    >
      {(close) => items.map((item, index) => entryOf(item, index, close))}
    </MenuButton>
  );
}

/**
 * Where the focus goes when the row `key` of the list holding `from` leaves (decision 13): the next row's first
 * button that isn't off (one that is takes no focus), else the previous row's, else `fallback`. Read it before the row
 * goes. `stays`: where others leave with it, whether the row of that key is still there then.
 */
export function focusAfterRow(
  from: Element | null,
  fallback: HTMLElement | null,
  stays: (key: string) => boolean = () => true,
): () => void {
  const row = from?.closest('tr[data-row]');
  const beside = (way: 'nextElementSibling' | 'previousElementSibling'): Element | null => {
    let at = row?.[way] ?? null;
    while (at instanceof HTMLElement && at.dataset.row !== undefined && !stays(at.dataset.row)) at = at[way];
    return at;
  };
  const next = beside('nextElementSibling') ?? beside('previousElementSibling');
  const target = next?.querySelector<HTMLElement>('button:not(:disabled), a[href]') ?? fallback;
  return () => target?.focus();
}

/** The row `key` of the admin list inside `scope`, for focusAfterRow. */
export function rowIn(scope: ParentNode | null | undefined, key: string): Element | null {
  return scope?.querySelector(`tr[data-row="${key}"]`) ?? null;
}

/**
 * Moves the focus once the page has drawn what an action changed (decision 13): `later(focus)` after the
 * action, with `focus` from `focusAfterRow` or a status line's.
 */
export function useFocusLater(): (focus: () => void) => void {
  const [next, setNext] = useState<{ focus(): void } | null>(null);
  useEffect(() => {
    if (!next) return;
    setNext(null);
    next.focus();
  }, [next]);
  return useCallback((focus: () => void) => setNext({ focus }), []);
}
