/**
 * The Catalogue's tree (M10 spec §6.3): Equipment's sites, groups and items in the tree's order, each item with its
 * picture, category, units, whether it needs a qualification and its last day offered; then the items in no place of
 * it. Each entry's actions move it up, down, into the group above or out of its group, one write each; a group's also
 * add a group or an item inside it, rename it, print its QR codes, or remove it, which the server allows only when it
 * is empty and otherwise says how many entries are in it. Each entry's actions are a menu, at any width; a group's
 * "Add an item inside" stays in view, an item's name opens it. After a move the tree is read again and the focus goes
 * back to the same action, as Advanced's tree does; a group's form closed with Cancel gives it back to the menu.
 */
import type { Problem } from '@open-scheduler/core';
import { Children, isValidElement, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useFocusLater } from '../../admin/list';
import { formatDay } from '../../admin/numbers';
import { formProblem } from '../../admin/refusal';
import type { Move } from '../../admin/tree';
import { problemOf } from '../../api/problems';
import { useImages } from '../../api/use-images';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Disclosure, useCloseDisclosure } from '../../shell/disclosure';
import { ConfirmButton } from '../../ui/confirm-button';
import { Field } from '../../ui/field';
import { Form } from '../../ui/form';
import { productBase } from '../addresses';
import type { EquipmentData } from './data';
import {
  addGroup,
  type EquipmentItem,
  type EquipmentNode,
  type EquipmentTree,
  moveNode,
  removeGroup,
  renameGroup,
} from './tree';

/** The Catalogue's address with `query` (`?item=…`), at the organization's Equipment. */
export function catalogueHref(organization: string, query = ''): string {
  return `${productBase(organization, 'products.equipment')}/catalogue${query}`;
}

/** Another page of Equipment's (`settings`) with `query`. */
export function equipmentHref(organization: string, page: string, query = ''): string {
  return `${productBase(organization, 'products.equipment')}/${page}${query}`;
}

/** What the view before this one said it did (a deletion), passed along as the navigation's state. */
export function useSaid(): string | null {
  const state: unknown = useLocation().state;
  return state && typeof state === 'object' && 'said' in state && typeof state.said === 'string' ? state.said : null;
}

/**
 * A row's actions, at any width: `primary` in view, the rest in a menu named for the row ("Actions for Lab"), which
 * closes when the focus leaves it (by keyboard, for the next row); none without any. `open`: the menu starts
 * open, for an entry the tree drew anew after its move. (Side by side, a group's nine wrapped onto lines of their own.)
 */
export function RowMenu(props: { name: string; open?: boolean; primary?: ReactNode; children?: ReactNode }) {
  const { t } = useI18n();
  const items = Children.toArray(props.children);
  return (
    <span className="row-actions catalogue-actions">
      {props.primary}
      {items.length > 0 && (
        <Disclosure
          label={t('app.admin.actions')}
          ariaLabel={t('app.admin.actionsFor', { name: props.name })}
          className="row-actions-menu"
          initialOpen={props.open}
          closeOnFocusOut
        >
          <ul className="menu-list">
            {items.map((item, index) => (
              <li key={isValidElement(item) && item.key !== null ? item.key : index}>{item}</li>
            ))}
          </ul>
        </Disclosure>
      )}
    </span>
  );
}

/** A menu's entry that opens a group's form in place: it closes the menu, which mustn't lie over the form. */
function FormEntry(props: { action: string; onChoose(): void; children: ReactNode }) {
  const close = useCloseDisclosure();
  return (
    <button
      type="button"
      className="button"
      data-action={props.action}
      onClick={() => {
        close();
        props.onChoose();
      }}
    >
      {props.children}
    </button>
  );
}

/** The menu button of the tree's entry `id` in `list`, else the toolbar's "Add a site" (`site`). */
function menuOf(list: HTMLUListElement | null, id: string | null, site: HTMLButtonElement | null): HTMLElement | null {
  if (id === null) return site;
  const row = [...(list?.querySelectorAll<HTMLElement>('li[data-node]') ?? [])].find(
    (element) => element.dataset.node === id,
  );
  return row?.querySelector<HTMLElement>(':scope > .catalogue-entry .disclosure-button') ?? null;
}

/** An item's picture, decorative beside its name. */
export function ItemPicture(props: { file: string }) {
  const { library } = useClients();
  const picture = useImages(library);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void picture(props.file).then((found) => {
      if (live) setUrl(found);
    });
    return () => {
      live = false;
    };
  }, [picture, props.file]);
  if (!url) return <span className="catalogue-picture" aria-hidden="true" />;
  return <img className="catalogue-picture" src={url} alt="" />;
}

/** An item's name, linked to its form, with its picture and notes. */
function ItemSummary(props: { organization: string; data: EquipmentData; item: EquipmentItem }) {
  const { t, tag } = useI18n();
  const { item } = props;
  const category = props.data.allCategories.find((each) => each.id === item.categoryId);
  const image = typeof item.fields.image === 'string' && item.fields.image !== '' ? item.fields.image : null;
  const notes = [
    category?.name ?? null,
    item.capacity > 1 ? t('app.equipment.catalogue.units', { count: item.capacity }) : null,
    item.required || category?.qualificationRequired ? t('app.equipment.catalogue.needsQualification') : null,
    item.activeUntil ? t('app.equipment.catalogue.retired', { date: formatDay(item.activeUntil, tag) }) : null,
  ].filter((note): note is string => note !== null);
  return (
    <span className="catalogue-item">
      {image && <ItemPicture file={image} />}
      <span className="catalogue-item-text">
        <Link
          className="catalogue-entry-name"
          to={catalogueHref(props.organization, `?item=${encodeURIComponent(item.id)}`)}
        >
          {item.name}
        </Link>
        {notes.length > 0 && (
          <span className="catalogue-item-notes">
            {notes.map((note) => (
              <span key={note}>{note}</span>
            ))}
          </span>
        )}
      </span>
    </span>
  );
}

/** A group's name asked for in place: a new group's (or site's), or a group's new name. */
function GroupForm(props: {
  label: string;
  field: string;
  submit: string;
  initial?: string;
  onSubmit(label: string): Promise<void>;
  onCancel(): void;
}) {
  const { t } = useI18n();
  return (
    <Form
      className="form catalogue-group-form"
      label={props.label}
      onSubmit={async (data) => {
        const label = String(data.get('label') ?? '').trim();
        if (!label) throw formProblem([{ path: ['label'], code: 'app.equipment.catalogue.nameNeeded' }]);
        await props.onSubmit(label);
      }}
      submit={props.submit}
      actions={
        <button type="button" className="button" onClick={props.onCancel}>
          {t('app.cancel')}
        </button>
      }
    >
      <Field
        name="label"
        label={props.field}
        autoComplete="off"
        required
        defaultValue={props.initial}
        // The form opens in place of the action that asked for it.
        autoFocus
      />
    </Form>
  );
}

const MOVES: readonly { move: Move; label: string }[] = [
  { move: 'up', label: 'app.equipment.catalogue.moveUp' },
  { move: 'down', label: 'app.equipment.catalogue.moveDown' },
  { move: 'in', label: 'app.equipment.catalogue.moveIn' },
  { move: 'out', label: 'app.equipment.catalogue.moveOut' },
];

/** A group's form open in place: a new group inside `node` (null: a site), or `node`'s new name. */
type Editing = { node: string | null; kind: 'add' } | { node: string; kind: 'rename' };

/** Where the focus goes once the tree is read again after a move: the moved entry's same action. */
interface FocusAfter {
  id: string;
  action: Move;
  before: EquipmentTree;
}

export function CatalogueTree(props: {
  organization: string;
  workspace: string;
  data: EquipmentData;
  tree: EquipmentTree;
  /** Read the tree again; `sites`: a site changed, so Equipment's data (its sites) is read again too. */
  changed(sites: boolean): void;
}) {
  const { t, translator } = useI18n();
  const { library, products } = useClients();
  const { tree, organization } = props;
  const said = useSaid();
  const [status, setStatus] = useState<string | null | undefined>(undefined);
  const [refusal, setRefusal] = useState<{ node: string; problem: Problem } | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [focusAfter, setFocusAfter] = useState<FocusAfter | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const siteButton = useRef<HTMLButtonElement>(null);
  const later = useFocusLater();
  const outsideId = useId();

  // A deletion the item's form made: said once the view is drawn, where a keyboard user is.
  useEffect(() => {
    if (said) statusLine.current?.focus();
  }, [said]);

  // After a move, once the tree is read again: the entry's same action, else its first one still on, else its menu.
  useEffect(() => {
    if (!focusAfter || tree === focusAfter.before) return;
    setFocusAfter(null);
    const row = [...(list.current?.querySelectorAll<HTMLElement>('li[data-node]') ?? [])].find(
      (element) => element.dataset.node === focusAfter.id,
    );
    const own = row?.querySelector<HTMLElement>('.catalogue-entry');
    const buttons = [...(own?.querySelectorAll<HTMLButtonElement>('button[data-action]') ?? [])].filter(
      (button) => !button.disabled && !button.closest('[hidden]'),
    );
    const target =
      buttons.find((button) => button.dataset.action === focusAfter.action) ??
      buttons[0] ??
      own?.querySelector<HTMLElement>('.disclosure-button');
    target?.focus();
  }, [focusAfter, tree]);

  const children = new Map<string | null, EquipmentNode[]>();
  for (const node of tree.nodes) {
    const siblings = children.get(node.parentId);
    if (siblings) siblings.push(node);
    else children.set(node.parentId, [node]);
  }
  const itemOf = (node: EquipmentNode) => (node.resourceId === null ? undefined : tree.items.get(node.resourceId));
  const nameOf = (node: EquipmentNode): string => {
    if (node.resourceId === null) return node.label || t('app.equipment.catalogue.unnamedGroup');
    return itemOf(node)?.name ?? t('app.equipment.catalogue.otherEntry');
  };
  const outside = [...tree.items.values()].filter((item) => item.node === null);

  const say = (text: string | null) => {
    setRefusal(null);
    setStatus(text);
  };

  const move = async (node: EquipmentNode, how: Move) => {
    say(null);
    let placed: Awaited<ReturnType<typeof moveNode>>;
    try {
      placed = await moveNode(library, tree.nodes, node.id, how);
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      setRefusal({ node: node.id, problem: found.problem });
      props.changed(false); // what the server has, which may no longer be what the page shows
      return;
    }
    if (!placed) return;
    setStatus(t('app.equipment.catalogue.moved', { name: nameOf(node) }));
    setFocusAfter({ id: node.id, action: how, before: tree });
    props.changed(node.resourceId === null && (node.parentId === null || placed.parent_id === null));
  };

  const remove = async (node: EquipmentNode) => {
    say(null);
    try {
      await removeGroup(products, node.id);
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (found.problem.status !== 404) {
        setRefusal({ node: node.id, problem: found.problem });
        return;
      }
    }
    setStatus(t('app.equipment.catalogue.removed', { name: nameOf(node) }));
    later(() => statusLine.current?.focus());
    props.changed(node.parentId === null);
  };

  const add = async (parent: string | null, label: string) => {
    say(null);
    await addGroup(library, props.workspace, parent, label);
    setEditing(null);
    setStatus(t('app.equipment.catalogue.added', { name: label }));
    later(() => statusLine.current?.focus());
    props.changed(parent === null);
  };

  const rename = async (node: EquipmentNode, label: string) => {
    say(null);
    await renameGroup(library, node.id, label);
    setEditing(null);
    setStatus(t('app.equipment.catalogue.renamed', { name: label }));
    later(() => statusLine.current?.focus());
    props.changed(node.parentId === null);
  };

  /** Closes a group's form without a change: the focus goes back to the menu it was opened from. */
  const cancel = (node: string | null) => {
    setEditing(null);
    later(() => menuOf(list.current, node, siteButton.current)?.focus());
  };

  const groupActions = (node: EquipmentNode) => [
    <FormEntry key="add" action="add" onChoose={() => setEditing({ node: node.id, kind: 'add' })}>
      {t('app.equipment.catalogue.addGroupInside')}
    </FormEntry>,
    <FormEntry key="rename" action="rename" onChoose={() => setEditing({ node: node.id, kind: 'rename' })}>
      {t('app.equipment.catalogue.rename')}
    </FormEntry>,
    <Link key="qr" className="button" to={catalogueHref(organization, `?qr=${encodeURIComponent(node.id)}`)}>
      {t('app.equipment.catalogue.qr')}
    </Link>,
    ...moveActions(node),
    <ConfirmButton
      key="remove"
      label={t('app.equipment.catalogue.remove')}
      confirm={t('app.equipment.catalogue.removeConfirm')}
      question={t('app.equipment.catalogue.removeQuestion')}
      onConfirm={() => void remove(node)}
    />,
  ];

  function moveActions(node: EquipmentNode) {
    return MOVES.map((item) => (
      <button
        key={item.move}
        type="button"
        className="button"
        data-action={item.move}
        disabled={!canMove(tree.nodes, node, item.move)}
        onClick={() => void move(node, item.move)}
      >
        {t(item.label)}
      </button>
    ));
  }

  const entry = (node: EquipmentNode): ReactNode => {
    const name = nameOf(node);
    const item = itemOf(node);
    const group = node.resourceId === null;
    const kids = children.get(node.id) ?? [];
    return (
      <li key={node.id} data-node={node.id}>
        <div className={group ? 'tree-entry catalogue-entry catalogue-group' : 'tree-entry catalogue-entry'}>
          {item ? (
            <ItemSummary organization={organization} data={props.data} item={item} />
          ) : (
            <span className="catalogue-entry-name">{name}</span>
          )}
          <RowMenu
            name={name}
            open={focusAfter?.id === node.id}
            primary={
              group && (
                <Link
                  className="button"
                  to={catalogueHref(organization, `?item=new&place=${encodeURIComponent(node.id)}`)}
                  aria-label={t('app.equipment.catalogue.addItemInsideOf', { name })}
                >
                  {t('app.equipment.catalogue.addItemInside')}
                </Link>
              )
            }
          >
            {group ? groupActions(node) : moveActions(node)}
          </RowMenu>
        </div>
        {refusal?.node === node.id && (
          <p className="field-error" role="alert">
            {translator.formatProblem(refusal.problem)}
          </p>
        )}
        {editing?.node === node.id &&
          (editing.kind === 'add' ? (
            <GroupForm
              label={t('app.equipment.catalogue.addGroupInside')}
              field={t('app.equipment.catalogue.groupName', { name })}
              submit={t('app.equipment.catalogue.add')}
              onSubmit={(label) => add(node.id, label)}
              onCancel={() => cancel(node.id)}
            />
          ) : (
            <GroupForm
              label={t('app.equipment.catalogue.rename')}
              field={t('app.equipment.catalogue.newName', { name })}
              submit={t('app.save')}
              initial={node.label ?? ''}
              onSubmit={(label) => rename(node, label)}
              onCancel={() => cancel(node.id)}
            />
          ))}
        {kids.length > 0 && <ul className="tree-children">{kids.map(entry)}</ul>}
      </li>
    );
  };

  return (
    <>
      <p className="list-note" role="status" tabIndex={-1} ref={statusLine}>
        {status === undefined ? said : status}
      </p>
      <div className="admin-toolbar">
        <button
          ref={siteButton}
          type="button"
          className="button"
          onClick={() => setEditing({ node: null, kind: 'add' })}
        >
          {t('app.equipment.catalogue.addSite')}
        </button>
        <Link className="button" to={catalogueHref(organization, '?item=new')}>
          {t('app.equipment.catalogue.addItem')}
        </Link>
        <Link className="button" to={catalogueHref(organization, '?qr=all')}>
          {t('app.equipment.catalogue.printQr')}
        </Link>
      </div>
      {editing?.node === null && (
        <GroupForm
          label={t('app.equipment.catalogue.addSite')}
          field={t('app.equipment.catalogue.siteName')}
          submit={t('app.equipment.catalogue.add')}
          onSubmit={(label) => add(null, label)}
          onCancel={() => cancel(null)}
        />
      )}
      {tree.nodes.length === 0 ? (
        <p>{t('app.equipment.catalogue.empty')}</p>
      ) : (
        <ul className="tree catalogue-tree" ref={list}>
          {(children.get(null) ?? []).map(entry)}
        </ul>
      )}
      {outside.length > 0 && (
        <section className="admin-section" aria-labelledby={outsideId}>
          <h3 id={outsideId}>{t('app.equipment.catalogue.notPlaced')}</h3>
          <p className="field-hint">{t('app.equipment.catalogue.notPlacedHint')}</p>
          <ul className="tree catalogue-tree">
            {outside.map((item) => (
              <li key={item.id}>
                <div className="tree-entry catalogue-entry">
                  <ItemSummary organization={organization} data={props.data} item={item} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** Whether `node` can move that way, as `moveNode` would find it; into the entry above only when that is a group. */
function canMove(nodes: readonly EquipmentNode[], node: EquipmentNode, move: Move): boolean {
  const siblings = nodes.filter((each) => each.parentId === node.parentId);
  const index = siblings.findIndex((each) => each.id === node.id);
  if (move === 'up') return index > 0;
  if (move === 'in') return index > 0 && siblings[index - 1]?.resourceId === null;
  if (move === 'down') return index < siblings.length - 1;
  return node.parentId !== null;
}
