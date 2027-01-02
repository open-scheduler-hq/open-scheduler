/**
 * Copy and paste on a plan's page (M12 spec §5.1), through the browser's own events: so it asks for no permission, and
 * the keys are those of every other page. What has the focus on the chart or in the list says what is copied and where
 * pasted tasks go. Marked text, a field, an open cell, a menu and a dialog keep their own copy and paste.
 */
import type { OsGantt } from '@open-scheduler/elements/gantt';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/provider';
import { type CopySource, copiedCell, copiedRows } from './copy-rows';
import { mayEdit } from './data';
import { type At, held, intoCells, oneCell } from './paste-cells';
import { type FromClipboard, fromClipboard, OWN_TYPE, PasteDialog } from './paste-dialog';
import { whyNot } from './paste-found';
import { valueText } from './paste-make';
import { heldNotes } from './paste-said';
import type { NotSaved, PlanState, PlanStore, Result } from './plan-store';
import { isKey, type Key } from './rows';
import type { Shown } from './shown';
import { sendOrKeep } from './task-dialog';
import { columnLabel } from './view-words';
import type { Words } from './words';

/** The row that has the focus, and its column, where that is on one cell of the chart's table. */
interface Place {
  id: string;
  key: Key | null;
}

/** Null until the chart is drawn; its script may not have run yet. */
const chart = (): Partial<OsGantt> & HTMLElement => document.querySelector('os-gantt') as OsGantt;

/** What has the focus, also in the chart. */
function focused(): Element | null {
  const at = document.activeElement;
  return at?.shadowRoot?.activeElement ?? at;
}

/** What has a copy and a paste of its own. */
const ITS_OWN = [
  'input, textarea, select, [contenteditable="true"], .b-editor, .b-float-root',
  '.dialog, [role="dialog"], [role="menu"], [role="listbox"]',
].join();

/** Whether the keys are the page's now, and not a field's, an open cell's, a menu's or a dialog's. */
const isOurs = (): boolean =>
  !focused()?.closest(ITS_OWN) && document.querySelector('.dialog, [role="dialog"], [role="alertdialog"]') === null;

function placeNow(): Place | null {
  const at = focused();
  const row = at?.closest<HTMLElement>('main [data-row], .b-grid-row[data-id], [data-task-id]');
  const id = row?.dataset.row ?? row?.dataset.id ?? row?.dataset.taskId;
  if (id === undefined) return null;
  const key = at?.closest<HTMLElement>('[data-column^="osg-"]')?.dataset.column?.slice('osg-'.length) ?? '';
  return { id, key: isKey(key) ? key : null };
}

/** Of the chart's rows, those the reader chose; none in the list, which has no such thing. */
const chosenNow = (): readonly string[] => chart()?.selected ?? [];

/** Whether the cell stands for its whole row. */
const isName = (key: Key | null) => key === null || key === 'number' || key === 'name';

interface Pasting {
  given: FromClipboard | null;
  after: string | null;
  at: At | null;
}

export interface CopyPaste {
  /** Copies tasks, a group with everything in it: for a menu, whose press the browser takes for the reader's wish. */
  copyRows(ids: readonly string[]): void;
  /** Opens "Paste tasks" with its field, for tasks that are to stand after this one. */
  pasteAt(id: string): void;
  /** The same for the chosen row, if there is one. */
  paste(): void;
  dialog: ReactNode;
}

export function useCopyPaste(props: {
  /** Null while the plan isn't there. */
  store: PlanStore | null;
  state: PlanState;
  words: Words;
  shown: Shown;
  columns: readonly Key[];
  /** Whether the chart or the list is there: a history has no tasks to copy. */
  tasks: boolean;
  /** What the page says: of what was copied, and of what can't be pasted; null: what it said before is over. */
  onSaid(sentence: string | null): void;
  /** What was pasted, said beside an "Undo"; the first new task's id, for the focus. */
  onPasted(sentence: string, id: string | null): void;
  onRefused(name: string | undefined, result: NotSaved): void;
}): CopyPaste {
  const { store, state, words, shown, columns } = props;
  const { t } = words;
  const { translator } = useI18n();
  const { plan } = state;
  const edits = plan !== null && mayEdit(plan.own_role) && !plan.archived;
  const [pasting, setPasting] = useState<Pasting | null>(null);
  /** What `copyRows` was asked for, until the browser's event asks for it. */
  const asked = useRef<readonly string[] | null>(null);

  const source: CopySource | null = plan && {
    words,
    settings: plan.settings,
    tasks: state.tasks,
    byId: state.byId,
    links: state.links,
    shown,
    columns,
  };

  /** What the reader means by the key: rows, or one cell; null: nothing of ours. */
  const meant = (): readonly string[] | { id: string; key: Key } | null => {
    if (asked.current) return asked.current;
    if (!source || !props.tasks || !isOurs() || document.getSelection()?.toString()) return null;
    const place = placeNow();
    if (!place || !state.byId.has(place.id)) return null;
    const chosen = chosenNow();
    if (chosen.length > 1 && chosen.includes(place.id)) return chosen;
    return place.key === null || isName(place.key) ? [place.id] : { id: place.id, key: place.key };
  };

  const copied = (event: ClipboardEvent) => {
    const what = event.clipboardData && !event.defaultPrevented && meant();
    asked.current = null;
    if (!what || !source) return;
    const made = 'key' in what ? copiedCell(what.id, what.key, source) : copiedRows(what, source);
    if (!made) return;
    props.onSaid(made.said);
    if (made.text === '') return;
    event.preventDefault();
    event.clipboardData?.setData('text/plain', made.text);
    if (made.own !== null) event.clipboardData?.setData(OWN_TYPE, made.own);
  };

  /** One value for one cell: written as if it were typed there. */
  const write = async (text: string, at: At): Promise<boolean> => {
    const value = oneCell(text);
    const task = state.byId.get(at.id);
    if (!store || !plan || !task || !value) return false;
    const into = intoCells(text, at, columns, { ...plan, byId: state.byId, links: state.links }, words);
    if (!into) return false;
    const named = { name: task.name, column: columnLabel(t, at.key, plan.settings.fields) };
    const [fault] = into.problems;
    if (fault && into.count === 0) {
      props.onSaid(t('app.gantt.paste.notWritten', { ...named, text: value, why: whyNot(words, fault) }));
      return true;
    }
    props.onSaid(null);
    if (into.count === 0) return true;
    const answered = (result: Result, name?: string) => {
      if (!result.ok) return props.onRefused(name, result);
      // What is there now: a link may hold it at another date than the one that was pasted.
      const now = store.state.byId.get(at.id);
      const there = now && valueText(words, plan.settings, at.key, held(now, at.key));
      const said = t('app.gantt.paste.wrote', { ...named, text: there || value });
      props.onPasted([said, ...heldNotes(result.notes, words, translator)].join(' '), null);
    };
    const result = await sendOrKeep(store, into.operations, (late) => answered(late, task.name));
    if (result === 'kept') props.onSaid(t('app.gantt.dialog.later'));
    else answered(result);
    return true;
  };

  /** The row that new tasks are to stand after: the one with the focus, else the last that is chosen. */
  const after = (): string | null => {
    const id = placeNow()?.id ?? chosenNow().at(-1);
    return id !== undefined && state.byId.has(id) ? id : null;
  };

  const pasted = (event: ClipboardEvent) => {
    if (!event.clipboardData || event.defaultPrevented || !edits || !props.tasks || !isOurs()) return;
    event.preventDefault();
    const given = fromClipboard(event.clipboardData);
    if (!given.own && given.text.trim() === '') return props.onSaid(t('app.gantt.paste.nothing'));
    const place = placeNow();
    const key = place?.key;
    const at = place && key && !isName(key) ? { id: place.id, key, rows: chart()?.rows ?? [] } : null;
    const open = () => setPasting({ given, after: after(), at });
    if (!at || given.own) return open();
    const where = after();
    write(given.text, at).then((done) => {
      if (!done) setPasting({ given, after: where, at });
    });
  };

  const heard = useRef({ copied, pasted, meant, pastes: edits && props.tasks });
  heard.current = { copied, pasted, meant, pastes: edits && props.tasks };
  useEffect(() => {
    const on = {
      copy: (event: ClipboardEvent) => heard.current.copied(event),
      paste: (event: ClipboardEvent) => heard.current.pasted(event),
      // Safari has its keys do nothing where nothing is marked, unless the page says here that it has something.
      beforecopy: (event: Event) => {
        if (heard.current.meant()) event.preventDefault();
      },
      beforepaste: (event: Event) => {
        if (heard.current.pastes && isOurs()) event.preventDefault();
      },
    };
    for (const [type, listener] of Object.entries(on)) window.addEventListener(type, listener as EventListener);
    return () => {
      for (const [type, listener] of Object.entries(on)) window.removeEventListener(type, listener as EventListener);
    };
  }, []);

  return {
    copyRows: (ids) => {
      asked.current = ids;
      document.execCommand('copy');
      if (asked.current) props.onSaid(t('app.gantt.paste.notCopied'));
      asked.current = null;
    },
    pasteAt: (id) => setPasting({ given: null, after: id, at: null }),
    paste: () => setPasting({ given: null, after: after(), at: null }),
    dialog: pasting && store && plan && edits && (
      <PasteDialog
        {...pasting}
        store={store}
        state={state}
        plan={plan}
        words={words}
        shown={columns}
        onAdded={props.onPasted}
        onClose={() => setPasting(null)}
        onLate={props.onRefused}
      />
    ),
  };
}
