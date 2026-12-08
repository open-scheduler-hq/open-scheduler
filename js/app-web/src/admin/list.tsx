/**
 * An admin list (part G plan, decision 3): a table that turns into cards when the list itself is narrow (a container
 * query, as the admin layout's navigation takes room beside it); each cell carries its column's label for the cards.
 */
import { Children, isValidElement, type ReactNode, useCallback, useEffect, useState } from 'react';
import { useI18n } from '../i18n/provider';
import { Disclosure } from '../shell/disclosure';

export interface Column<T> {
  key: string;
  label: string;
  cell(row: T): ReactNode;
}

export function AdminList<T>(props: {
  rows: readonly T[];
  columns: readonly Column<T>[];
  rowKey(row: T): string;
  actions?(row: T): ReactNode;
  empty: string;
  /** What the list is, for those who hear it (the section's heading shows it to the rest). */
  caption: string;
}) {
  const { t } = useI18n();
  if (props.rows.length === 0) return <p className="admin-empty">{props.empty}</p>;
  const actions = t('app.admin.actions');
  return (
    <div className="admin-list">
      <table>
        <caption className="visually-hidden">{props.caption}</caption>
        <thead>
          <tr>
            {props.columns.map((column) => (
              <th key={column.key} scope="col">
                {column.label}
              </th>
            ))}
            {props.actions && <th scope="col">{actions}</th>}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row) => {
            const key = props.rowKey(row);
            return (
              <tr key={key} data-row={key}>
                {props.columns.map((column) => (
                  <td key={column.key} data-label={column.label}>
                    {column.cell(row)}
                  </td>
                ))}
                {props.actions && (
                  <td data-label={actions} className="admin-actions">
                    {props.actions(row)}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * A row's actions: two side by side, more folded behind "Actions" (`name`: the row's, for the button's label). `open`:
 * folded ones start open (part H2 plan, decision 4: an entry moved elsewhere in a tree reopens its actions).
 */
export function RowActions(props: { name?: string; open?: boolean; children: ReactNode }) {
  const { t } = useI18n();
  const items = Children.toArray(props.children);
  if (items.length <= 2) return <span className="row-actions">{items}</span>;
  return (
    <Disclosure
      label={t('app.admin.actions')}
      ariaLabel={props.name ? t('app.admin.actionsFor', { name: props.name }) : undefined}
      className="row-actions-menu"
      initialOpen={props.open}
    >
      <ul className="menu-list">
        {items.map((item, index) => (
          <li key={isValidElement(item) && item.key !== null ? item.key : index}>{item}</li>
        ))}
      </ul>
    </Disclosure>
  );
}

/**
 * Where the focus goes when the row `key` of the list holding `from` leaves (decision 13): the next row's first
 * button, else the previous row's, else `fallback`. Read it before the row goes.
 */
export function focusAfterRow(from: Element | null, fallback: HTMLElement | null): () => void {
  const row = from?.closest('tr[data-row]');
  const next = row?.nextElementSibling ?? row?.previousElementSibling ?? null;
  const target = next?.querySelector<HTMLElement>('button, a[href]') ?? fallback;
  return () => target?.focus();
}

/** The row `key` of the admin list inside `scope`, for focusAfterRow. */
export function rowIn(scope: ParentNode | null | undefined, key: string): Element | null {
  return scope?.querySelector(`tr[data-row="${key}"]`) ?? null;
}

/**
 * Moves the focus once the page has drawn what an action changed (decision 13; review I3): `later(focus)` after the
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
