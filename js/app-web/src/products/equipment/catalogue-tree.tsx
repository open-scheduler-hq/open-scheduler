/**
 * The Catalogue's tree (M10 spec §6.3): Equipment's sites, groups and items in the tree's order, each item with its
 * picture, category, units, whether it needs a qualification and its last day offered; then the items in no place of
 * it. Each entry's actions move it up, down, into the group above or out of its group, one write each; a group's also
 * add a group or an item inside it, rename it, print its QR codes, or remove it, which the server allows only when it
 * is empty and otherwise says how many entries are in it. Each entry's actions are a menu, at any width; a group's
 * "Add an item inside" stays in view, an item's name opens it. After a move the tree is read again and the focus goes
 * back to the same action, as Advanced's tree does; a group's form closed with Cancel gives it back to the menu.
 */
import FolderOutlined from '@mui/icons-material/FolderOutlined';
import PlaceOutlined from '@mui/icons-material/PlaceOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { RowRefusal, useFocusLater } from '../../admin/list';
import { formatDay } from '../../admin/numbers';
import { formProblem } from '../../admin/refusal';
import { StatusLine } from '../../admin/status-line';
import type { Move } from '../../admin/tree-shape';
import { problemOf } from '../../api/problems';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Actions } from '../../ui/actions';
import { ConfirmButton } from '../../ui/confirm-button';
import { Empty } from '../../ui/empty';
import { Field } from '../../ui/field';
import { Form } from '../../ui/form';
import type { EquipmentData } from './data';
import { ItemTile } from './parts';
import { RowMenu } from './row-menu';
import {
  addGroup,
  type EquipmentItem,
  type EquipmentNode,
  type EquipmentTree,
  moveNode,
  removeGroup,
  renameGroup,
} from './tree';
import { catalogueHref, useSaid } from './view';

/** The entries under each other in one frame, each deeper one behind a line. */
const Entries = styled('ul')(({ theme }) => {
  const { palette } = theme.vars ?? theme;
  return {
    listStyle: 'none',
    margin: 0,
    padding: 6,
    border: `1px solid ${palette.divider}`,
    borderRadius: 10,
    '& ul[data-inside]': {
      listStyle: 'none',
      margin: '0 0 0 25px',
      padding: '0 0 0 12px',
      borderInlineStart: `1px solid ${palette.divider}`,
      [theme.breakpoints.down('sm')]: { marginInlineStart: 10, paddingInlineStart: 8 },
    },
    '& [data-entry]': {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '6px 12px',
      minHeight: 48,
      padding: '6px 8px',
      borderRadius: 7,
    },
    '& [data-entry]:hover': { backgroundColor: palette.background.hover },
    '& form': { padding: '8px 8px 14px' },
  };
});

/** The actions' button of the tree's entry `id` in `list`, else "Add a site" (`site`). */
function menuOf(list: HTMLUListElement | null, id: string | null, site: HTMLButtonElement | null): HTMLElement | null {
  if (id === null) return site;
  const row = [...(list?.querySelectorAll<HTMLElement>('li[data-node]') ?? [])].find(
    (element) => element.dataset.node === id,
  );
  return row?.querySelector<HTMLElement>(':scope > [data-entry] button[data-actions]') ?? null;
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
    <>
      <ItemTile
        file={image}
        name={item.name}
        categories={props.data.allCategories}
        category={item.categoryId}
        size={36}
      />
      {/* Room for a word of a name on the narrowest phone: the button wraps under it before the word breaks. */}
      <Box sx={{ flex: { xs: '1 1 8.5rem', sm: '1 1 0' }, minWidth: 0, overflowWrap: 'anywhere' }}>
        <MuiLink
          component={Link}
          data-name=""
          to={catalogueHref(props.organization, `?item=${encodeURIComponent(item.id)}`)}
          sx={{ color: 'text.primary', fontWeight: 550 }}
        >
          {item.name}
        </MuiLink>
        {notes.length > 0 && (
          <Box
            component="span"
            sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1.5, typography: 'body2', color: 'text.secondary' }}
          >
            {notes.map((note) => (
              <span key={note}>{note}</span>
            ))}
          </Box>
        )}
      </Box>
    </>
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
      label={props.label}
      onSubmit={async (data) => {
        const label = String(data.get('label') ?? '').trim();
        if (!label) throw formProblem([{ path: ['label'], code: 'app.equipment.catalogue.nameNeeded' }]);
        await props.onSubmit(label);
      }}
      submit={props.submit}
      actions={
        <Button variant="text" onClick={props.onCancel}>
          {t('app.cancel')}
        </Button>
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
    const own = row?.querySelector<HTMLElement>(':scope > [data-entry]');
    const buttons = [...(own?.querySelectorAll<HTMLButtonElement>('button[data-action]') ?? [])].filter(
      (button) => !button.disabled && !button.closest('[hidden]'),
    );
    const target =
      buttons.find((button) => button.dataset.action === focusAfter.action) ??
      buttons[0] ??
      own?.querySelector<HTMLElement>('button[data-actions]');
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

  /** A group's; one that opens a form in place hides them first: they mustn't lie over the form. */
  const groupActions = (node: EquipmentNode, close: () => void) => {
    const edit = (kind: Editing['kind']) => () => {
      close();
      setEditing({ node: node.id, kind });
    };
    return [
      <Button key="add" data-action="add" onClick={edit('add')}>
        {t('app.equipment.catalogue.addGroupInside')}
      </Button>,
      <Button key="rename" data-action="rename" onClick={edit('rename')}>
        {t('app.equipment.catalogue.rename')}
      </Button>,
      <Button key="qr" component={Link} to={catalogueHref(organization, `?qr=${encodeURIComponent(node.id)}`)}>
        {t('app.equipment.catalogue.qr')}
      </Button>,
      ...moveActions(node),
      <ConfirmButton
        key="remove"
        label={t('app.equipment.catalogue.remove')}
        confirm={t('app.equipment.catalogue.removeConfirm')}
        question={t('app.equipment.catalogue.removeQuestion')}
        onConfirm={() => void remove(node)}
      />,
    ];
  };

  function moveActions(node: EquipmentNode) {
    return MOVES.map((item) => (
      <Button
        key={item.move}
        data-action={item.move}
        disabled={!canMove(tree.nodes, node, item.move)}
        onClick={() => void move(node, item.move)}
      >
        {t(item.label)}
      </Button>
    ));
  }

  const entry = (node: EquipmentNode): ReactNode => {
    const name = nameOf(node);
    const item = itemOf(node);
    const group = node.resourceId === null;
    const kids = children.get(node.id) ?? [];
    return (
      <li key={node.id} data-node={node.id}>
        <div data-entry={group ? 'group' : 'item'}>
          {item ? (
            <ItemSummary organization={organization} data={props.data} item={item} />
          ) : (
            <>
              <Box
                aria-hidden="true"
                sx={{ flex: 'none', display: 'flex', justifyContent: 'center', width: 36, color: 'text.secondary' }}
              >
                {node.parentId === null ? <PlaceOutlined /> : <FolderOutlined />}
              </Box>
              <Typography
                component="span"
                data-name=""
                sx={{
                  // A group has two buttons, which take a line under its name on a phone.
                  flex: { xs: group ? '1 1 calc(100% - 48px)' : '1 1 0', sm: '1 1 0' },
                  minWidth: 0,
                  overflowWrap: 'anywhere',
                  fontWeight: group ? 600 : 400,
                }}
              >
                {name}
              </Typography>
            </>
          )}
          <RowMenu
            name={name}
            open={focusAfter?.id === node.id}
            primary={
              group && (
                <Button
                  component={Link}
                  size="small"
                  to={catalogueHref(organization, `?item=new&place=${encodeURIComponent(node.id)}`)}
                  aria-label={t('app.equipment.catalogue.addItemInsideOf', { name })}
                >
                  {t('app.equipment.catalogue.addItemInside')}
                </Button>
              )
            }
          >
            {(close) => (group ? groupActions(node, close) : moveActions(node))}
          </RowMenu>
        </div>
        {refusal?.node === node.id && (
          <Box sx={{ px: 1, pb: 1 }}>
            <RowRefusal>{translator.formatProblem(refusal.problem)}</RowRefusal>
          </Box>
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
        {kids.length > 0 && <ul data-inside="">{kids.map(entry)}</ul>}
      </li>
    );
  };

  const site = (
    <Button ref={siteButton} onClick={() => setEditing({ node: null, kind: 'add' })}>
      {t('app.equipment.catalogue.addSite')}
    </Button>
  );
  const item = (
    <Button component={Link} variant="contained" color="primary" to={catalogueHref(organization, '?item=new')}>
      {t('app.equipment.catalogue.addItem')}
    </Button>
  );
  const nothing = tree.nodes.length === 0;
  const blank = nothing && outside.length === 0;
  return (
    <>
      <StatusLine ref={statusLine}>{status === undefined ? said : status}</StatusLine>
      {!blank && (
        <Box sx={{ mb: 1.5 }}>
          <Actions>
            {item}
            {!nothing && site}
            <Button component={Link} to={catalogueHref(organization, '?qr=all')}>
              {t('app.equipment.catalogue.printQr')}
            </Button>
          </Actions>
        </Box>
      )}
      {editing?.node === null && (
        <Box sx={{ mb: 2 }}>
          <GroupForm
            label={t('app.equipment.catalogue.addSite')}
            field={t('app.equipment.catalogue.siteName')}
            submit={t('app.equipment.catalogue.add')}
            onSubmit={(label) => add(null, label)}
            onCancel={() => cancel(null)}
          />
        </Box>
      )}
      {nothing ? (
        <Empty
          title={t('app.equipment.catalogue.empty')}
          action={
            <Actions>
              {site}
              {blank && item}
            </Actions>
          }
        />
      ) : (
        <Entries ref={list}>{(children.get(null) ?? []).map(entry)}</Entries>
      )}
      {outside.length > 0 && (
        <Box component="section" aria-labelledby={outsideId} sx={{ mt: 3 }}>
          <Typography variant="h3" id={outsideId}>
            {t('app.equipment.catalogue.notPlaced')}
          </Typography>
          <Typography variant="body2" sx={{ mb: 1.25, color: 'text.secondary' }}>
            {t('app.equipment.catalogue.notPlacedHint')}
          </Typography>
          <Entries>
            {outside.map((item) => (
              <li key={item.id}>
                <div data-entry="item">
                  <ItemSummary organization={organization} data={props.data} item={item} />
                </div>
              </li>
            ))}
          </Entries>
        </Box>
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
