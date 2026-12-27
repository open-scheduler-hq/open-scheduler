/**
 * A workspace's tree (`…/workspaces/<id>/tree`): its entries, resources and groups, drawn
 * as the server keeps them (any entry can hold others: site → lab → instrument). Each entry's actions rename a group,
 * move it up, down, into the entry above or out of its parent, or remove it; dragging an entry onto another puts it
 * before that one, onto "Into …" last inside one, onto "At the end" last at the top. Every move is one `PATCH` with
 * the library's position (the index among the new siblings without the entry itself), and the tree is read again
 * after it, so nothing shows where the server didn't put it. Adding resources and groups and renaming a group are
 * dialogs over it (tree-dialogs.tsx). Without `admin` in the workspace's actions everything is off.
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { type DragEvent, useEffect, useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { NodeOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { PartActions } from '../ui/actions';
import { AddButton, useHolds } from '../ui/add-button';
import { ConfirmButton } from '../ui/confirm-button';
import { Empty } from '../ui/empty';
import { useFocusRow } from '../ui/focus-row';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { EntryActions } from './entry-actions';
import { useFocusLater } from './list';
import { readEachResource, readResourceNames } from './resource-names';
import { StatusLine } from './status-line';
import { AddGroupDialog, AddResourcesDialog, type Places, RenameGroupDialog } from './tree-dialogs';
import { dropTarget, type Move, moveTarget, type Place, shapeOf, type TreeRow, treeRows } from './tree-shape';
import { useWorkspaceAdmin, WorkspaceSection } from './workspace-layout';

const MOVES: readonly { move: Move; label: string }[] = [
  { move: 'up', label: 'app.tree.moveUp' },
  { move: 'down', label: 'app.tree.moveDown' },
  { move: 'in', label: 'app.tree.moveIn' },
  { move: 'out', label: 'app.tree.moveOut' },
];

const Entries = styled('ul')(({ theme }) => {
  const { palette } = theme.vars ?? theme;
  return {
    listStyle: 'none',
    margin: '0 0 24px',
    padding: 6,
    border: '1px solid',
    borderColor: palette.divider,
    borderRadius: 10,
    '& ul': {
      listStyle: 'none',
      margin: '0 0 0 15px',
      padding: '0 0 0 12px',
      borderInlineStart: `1px solid ${palette.divider}`,
    },
    '& .tree-entry': {
      position: 'relative',
      display: 'flex',
      flexWrap: 'wrap',
      // The name stays in line with "Actions" also while they are open under it, on a phone.
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: 8,
      minHeight: 40,
      padding: '4px 8px',
      borderRadius: 7,
    },
    '& .tree-entry:hover': { backgroundColor: palette.background.hover },
    '& .tree-entry[draggable="true"]': { cursor: 'grab' },
    '& .tree-name': { minWidth: 0, overflowWrap: 'anywhere' },
    '& .tree-group > .tree-name': { fontWeight: 600 },
    '& .drop-target': {
      display: 'flex',
      alignItems: 'center',
      minHeight: 36,
      margin: '2px 0',
      padding: '0 10px',
      border: `1px dashed ${palette.control.hover}`,
      borderRadius: 7,
      color: palette.text.secondary,
      fontSize: '0.8125rem',
    },
    // "Into …" lies over an entry's end (its actions' place), so starting a drag moves nothing on the page.
    '& .drop-into': {
      position: 'absolute',
      insetBlock: 3,
      insetInlineEnd: 6,
      maxWidth: '50%',
      minHeight: 0,
      margin: 0,
      overflow: 'hidden',
      whiteSpace: 'nowrap',
      backgroundColor: palette.background.paper,
    },
    '& .drop-over': { outline: `2px solid ${palette.primary.main}`, outlineOffset: -2, color: 'inherit' },
  };
});

/** The focus to put back once the tree is read again: an entry's action. */
interface FocusAfter {
  id: string;
  action: Move;
  before: readonly NodeOut[] | undefined;
}

export function TreePage() {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const { workspace, admin } = useWorkspaceAdmin();
  const names = useRef(new Map<string, string>());
  const everyRead = useRef(false);
  const read = useApi(
    async (signal) => {
      const nodes = await unwrap(
        library.GET('/v1/workspaces/{workspace_id}/nodes', {
          params: { path: { workspace_id: workspace.id } },
          signal,
        }),
      );
      const wanted = [
        ...new Set(nodes.flatMap((node) => (node.resource_id === null ? [] : [node.resource_id]))),
      ].filter((resource) => !names.current.has(resource));
      if (!everyRead.current) {
        names.current = await readResourceNames(library, signal, wanted);
        everyRead.current = true;
      } else if (wanted.length > 0) {
        for (const [resource, name] of await readEachResource(library, signal, wanted)) {
          names.current.set(resource, name);
        }
      }
      return nodes;
    },
    [library, workspace.id],
  );
  const [status, setStatus] = useState<Problem | string | null>(null);
  /** The dialog that is open: what it adds, or the group it renames. */
  const [dialog, setDialog] = useState<'resources' | 'group' | NodeOut | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  /** The drop target under the pointer while dragging: `before:<id>`, `into:<id>` or `end`. */
  const [over, setOver] = useState<string | null>(null);
  const [focusAfter, setFocusAfter] = useState<FocusAfter | null>(null);
  const [place, setPlace] = useState('');
  const list = useRef<HTMLUListElement>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const focusRow = useFocusRow(read.data, statusLine);

  const nodes = read.data ?? [];
  const rows = treeRows(nodes, names.current);
  const shape = shapeOf(nodes);
  const rowOf = new Map(rows.map((row) => [row.node.id, row]));
  const nameOf = (row: TreeRow) => row.name || t('app.tree.unnamed');
  const inTree = new Set(nodes.flatMap((node) => (node.resource_id === null ? [] : [node.resource_id])));
  const places: Places = { rows, chosen: rowOf.has(place) ? place : '', choose: setPlace };

  // After a move, once the tree is read again: the entry's same action, else its first one still on,
  // else its actions' button (a keyboard user can press it again).
  useEffect(() => {
    if (!focusAfter || read.data === focusAfter.before) return;
    setFocusAfter(null);
    const entry = [...(list.current?.querySelectorAll<HTMLElement>('li[data-node]') ?? [])].find(
      (element) => element.dataset.node === focusAfter.id,
    );
    const own = entry?.querySelector<HTMLElement>(':scope > .tree-entry');
    const buttons = [...(own?.querySelectorAll<HTMLButtonElement>('button[data-action]') ?? [])].filter(
      (button) => !button.disabled && !button.closest('[hidden]'),
    );
    const target =
      buttons.find((button) => button.dataset.action === focusAfter.action) ??
      buttons[0] ??
      own?.querySelector<HTMLButtonElement>('button[data-actions]');
    target?.focus();
  }, [focusAfter, read.data]);

  const refused = (error: unknown) => {
    const found = problemOf(error);
    if (found.handled) return;
    setStatus(found.problem);
    read.reload();
  };

  const send = async (row: TreeRow, target: Place, action: Move | null) => {
    setStatus(null);
    try {
      await unwrap(library.PATCH('/v1/nodes/{node_id}', { params: { path: { node_id: row.node.id } }, body: target }));
    } catch (error) {
      refused(error);
      return;
    }
    setStatus(t('app.tree.moved', { name: nameOf(row) }));
    if (action) setFocusAfter({ id: row.node.id, action, before: read.data });
    read.reload();
  };

  const open = (next: 'resources' | 'group' | NodeOut) => {
    setStatus(null);
    setDialog(next);
  };

  /** What a dialog did, in words, and the entry to go to; null while it stays open. */
  const done = (said: string, changed: string | null) => {
    setStatus(said);
    read.reload();
    if (changed !== null) focusRow(changed);
  };

  const remove = async (row: TreeRow) => {
    setStatus(null);
    try {
      await unwrap(library.DELETE('/v1/nodes/{node_id}', { params: { path: { node_id: row.node.id } } }));
    } catch (error) {
      refused(error);
      return;
    }
    setStatus(t('app.tree.removed', { name: nameOf(row) }));
    later(() => statusLine.current?.focus());
    read.reload();
  };

  const endDrag = () => {
    setDragging(null);
    setOver(null);
  };

  const drop = (event: DragEvent, target: string | null, into: boolean) => {
    event.preventDefault();
    event.stopPropagation();
    const moving = dragging;
    endDrag();
    const row = moving === null ? undefined : rowOf.get(moving);
    if (!admin || !row || moving === null) return;
    const answer = dropTarget(nodes, moving, target, into);
    if (answer === null) return;
    if ('cycle' in answer) {
      setStatus(t('node.cycle'));
      return;
    }
    void send(row, answer, null);
  };

  /** Lets the drag drop on the target `key`, and marks it as the one under the pointer: on entering it and on each
   * "over" after (Chromium sends the first "over" only later). */
  const allowDrop = (key: string) => (event: DragEvent) => {
    if (dragging === null) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    setOver(key);
  };
  const marked = (key: string, className: string) => (over === key ? `${className} drop-over` : className);

  const entry = (node: NodeOut) => {
    const row = rowOf.get(node.id);
    if (!row) return null;
    const name = nameOf(row);
    const kids = shape.children.get(node.id) ?? [];
    return (
      <li key={node.id} data-node={node.id}>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: dragging is the mouse's way; each entry's actions are the keyboard's. */}
        <div
          className={marked(`before:${node.id}`, row.group ? 'tree-entry tree-group' : 'tree-entry')}
          data-row={node.id}
          draggable={admin}
          onDragStart={(event) => {
            event.dataTransfer.setData('text/plain', node.id);
            event.dataTransfer.effectAllowed = 'move';
            setDragging(node.id);
          }}
          onDragEnd={endDrag}
          onDragEnter={allowDrop(`before:${node.id}`)}
          onDragOver={allowDrop(`before:${node.id}`)}
          onDrop={(event) => drop(event, node.id, false)}
        >
          <span className="tree-name">{name}</span>
          {/* Keyed: renamed, they are closed again. */}
          <EntryActions key={node.label} name={name} open={focusAfter?.id === node.id}>
            {row.group && (
              <Button data-action="rename" aria-haspopup="dialog" disabled={!admin} onClick={() => open(node)}>
                {t('app.tree.rename')}
              </Button>
            )}
            {MOVES.map((item) => {
              const target = moveTarget(nodes, node.id, item.move);
              return (
                <Button
                  key={item.move}
                  data-action={item.move}
                  disabled={!admin || target === null}
                  onClick={() => target && void send(row, target, item.move)}
                >
                  {t(item.label)}
                </Button>
              );
            })}
            <ConfirmButton
              label={t('app.tree.remove')}
              confirm={t('app.tree.removeConfirm')}
              question={t('app.tree.removeQuestion')}
              disabled={!admin}
              onConfirm={() => void remove(row)}
            />
          </EntryActions>
          {/* Laid over the entry's end, so that starting a drag moves nothing on the page; none on
              the entry being dragged, where a drop would do nothing. */}
          {dragging !== null && dragging !== node.id && (
            // biome-ignore lint/a11y/noStaticElementInteractions: dropping is the mouse's way; each entry's actions are the keyboard's.
            <span
              className={marked(`into:${node.id}`, 'drop-target drop-into')}
              onDragEnter={allowDrop(`into:${node.id}`)}
              onDragOver={allowDrop(`into:${node.id}`)}
              onDrop={(event) => drop(event, node.id, true)}
            >
              {t('app.tree.into', { name })}
            </span>
          )}
        </div>
        {kids.length > 0 && <ul>{kids.map(entry)}</ul>}
      </li>
    );
  };

  const holds = useHolds(read.data);
  const add = <AddButton onClick={() => open('resources')}>{t('app.tree.addResources')}</AddButton>;
  const group = <Button onClick={() => open('group')}>{t('app.tree.addGroup')}</Button>;
  return (
    <WorkspaceSection
      label="app.workspaceAdmin.tree"
      actions={
        admin &&
        holds && (
          <>
            {group}
            {add}
          </>
        )
      }
    >
      <StatusLine className="tree-status" ref={statusLine}>
        {typeof status === 'string' ? status : status && translator.formatProblem(status)}
      </StatusLine>
      {!admin && <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>}
      <Loaded loading={read.loading} problem={read.problem} reload={read.reload} kept={read.data !== undefined}>
        {nodes.length === 0 ? (
          <Empty
            title={t('app.tree.empty')}
            {...(admin
              ? {
                  text: t('app.tree.emptyText'),
                  action: (
                    <PartActions sx={{ justifyContent: 'center' }}>
                      {add}
                      {group}
                    </PartActions>
                  ),
                }
              : {})}
          />
        ) : (
          <>
            {admin && (
              <Typography variant="body2" sx={{ mb: 1.5, color: 'text.secondary' }}>
                {t('app.tree.hint')}
              </Typography>
            )}
            <Entries className="tree-entries" ref={list}>
              {(shape.children.get(null) ?? []).map(entry)}
              {dragging !== null && (
                <li
                  className={marked('end', 'drop-target')}
                  onDragEnter={allowDrop('end')}
                  onDragOver={allowDrop('end')}
                  onDrop={(event) => drop(event, null, false)}
                >
                  {t('app.tree.atEnd')}
                </li>
              )}
            </Entries>
          </>
        )}
      </Loaded>
      {dialog === 'resources' && (
        <AddResourcesDialog
          workspace={workspace.id}
          places={places}
          there={inTree}
          onAdded={(resources, entries, all) => {
            for (const resource of resources) names.current.set(resource.id, resource.name);
            const [first] = resources;
            const said =
              first && resources.length === 1
                ? t('app.admin.added', { name: first.name })
                : t('app.tree.addedCount', { count: resources.length });
            done(said, all ? (entries[0]?.id ?? null) : null);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'group' && (
        <AddGroupDialog
          workspace={workspace.id}
          places={places}
          onAdded={(entry, name) => done(t('app.admin.added', { name }), entry.id)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog !== null && typeof dialog === 'object' && (
        <RenameGroupDialog
          entry={dialog}
          onRenamed={(name) => done(t('app.tree.renamed', { name }), dialog.id)}
          onUnchanged={() => setStatus(t('app.admin.unchanged'))}
          onClose={() => setDialog(null)}
        />
      )}
    </WorkspaceSection>
  );
}
