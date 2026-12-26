/**
 * The sites in Equipment's Settings (M10 spec §6.2, §6.3): the top groups of Equipment's tree in its order, added and
 * renamed in a dialog, moved up and down among themselves, and removed when empty (the server refuses a site with entries in it
 * and says how many). A site's actions stay open while it moves, for the next step. What is inside a site is arranged
 * in the Catalogue.
 */
import AddOutlined from '@mui/icons-material/AddOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { useEffect, useRef, useState } from 'react';
import { EntryActions } from '../../admin/entry-actions';
import { formProblem } from '../../admin/refusal';
import { unwrap } from '../../api/problems';
import type { ApiState } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { Rows } from '../../reads/rows';
import { useClients } from '../../session/session';
import { ConfirmButton } from '../../ui/confirm-button';
import { Empty } from '../../ui/empty';
import { Field } from '../../ui/field';
import { useFocusRow } from '../../ui/focus-row';
import { FormDialog } from '../../ui/form-dialog';
import { Hint } from '../../ui/hint';
import { Loaded } from '../../ui/loaded';
import { Section, useStatus } from '../parts/section';
import { addGroup, type EquipmentNode, type EquipmentTree, removeGroup, renameGroup } from './tree';

/**
 * Where moving the site `id` up or down puts it: just before the site above it, or just after the one below, as the
 * library counts a position (among every other entry at the top level, items there too). Null at either end.
 */
export function siteMove(
  nodes: readonly EquipmentNode[],
  id: string,
  move: 'up' | 'down',
): { parent_id: null; position: number } | null {
  const top = nodes.filter((node) => node.parentId === null);
  const sites = top.filter((node) => node.resourceId === null);
  const at = sites.findIndex((node) => node.id === id);
  const other = at < 0 ? undefined : sites[move === 'up' ? at - 1 : at + 1];
  if (!other) return null;
  const index = top.filter((node) => node.id !== id).findIndex((node) => node.id === other.id);
  return { parent_id: null, position: move === 'up' ? index : index + 1 };
}

/** The line of the site `id` in `list`. */
function rowOf(list: HTMLUListElement | null, id: string): HTMLElement | null {
  return list?.querySelector<HTMLElement>(`li[data-row="${CSS.escape(id)}"]`) ?? null;
}

const labelOf = (data: FormData) => String(data.get('label') ?? '').trim();

export function SitesSection(props: { workspace: string; tree: ApiState<EquipmentTree> }) {
  const { t } = useI18n();
  const { library, products } = useClients();
  const status = useStatus();
  /** The site being renamed, or a new one. */
  const [editing, setEditing] = useState<EquipmentNode | 'new' | null>(null);
  const list = useRef<HTMLUListElement>(null);
  /** The site just moved and the way it went, until the tree with it is there. */
  const [moved, setMoved] = useState<{ id: string; move: 'up' | 'down'; before: EquipmentTree | null } | null>(null);
  const { tree } = props;
  const focusRow = useFocusRow(tree.data, status.line);
  const nodes = tree.data?.nodes ?? [];
  const sites = nodes.filter((node) => node.parentId === null && node.resourceId === null);

  // At either end the button pressed is off: the focus goes to the way back, rather than nowhere.
  useEffect(() => {
    if (!moved || tree.data === moved.before) return;
    setMoved(null);
    const row = rowOf(list.current, moved.id);
    const buttons = [...(row?.querySelectorAll<HTMLButtonElement>('button[data-move]:not(:disabled)') ?? [])];
    (buttons.find((button) => button.dataset.move === moved.move) ?? buttons[0])?.focus();
  }, [moved, tree.data]);

  /** One change, then the tree read again; a refusal is said as a sentence. */
  const change = async (work: () => Promise<unknown>, done: string, focus: boolean) => {
    status.say(null);
    try {
      await work();
    } catch (error) {
      status.refuse(error);
      tree.reload();
      return false;
    }
    status.say(done, focus);
    tree.reload();
    return true;
  };

  const named = (data: FormData) => {
    const label = labelOf(data);
    if (!label) throw formProblem([{ path: ['label'], code: 'app.equipment.settings.nameRequired' }]);
    return label;
  };

  const add = async (data: FormData) => {
    const label = named(data);
    status.say(null);
    const made = await addGroup(library, props.workspace, null, label);
    status.say(t('app.equipment.settings.siteAdded', { name: label }));
    tree.reload();
    focusRow(made.id);
  };

  const rename = async (site: EquipmentNode, data: FormData) => {
    const label = named(data);
    status.say(null);
    await renameGroup(library, site.id, label);
    status.say(t('app.equipment.settings.siteRenamed', { name: label }));
    tree.reload();
    focusRow(site.id);
  };

  const move = async (site: EquipmentNode, how: 'up' | 'down', place: { parent_id: null; position: number }) => {
    const before = tree.data ?? null;
    const done = await change(
      () => unwrap(library.PATCH('/v1/nodes/{node_id}', { params: { path: { node_id: site.id } }, body: place })),
      t('app.equipment.settings.siteMoved', { name: site.label ?? '' }),
      false,
    );
    if (done) setMoved({ id: site.id, move: how, before });
  };

  const siteLine = (site: EquipmentNode) => {
    const name = site.label ?? '';
    const up = siteMove(nodes, site.id, 'up');
    const down = siteMove(nodes, site.id, 'down');
    return (
      <>
        <Box
          component="span"
          data-name=""
          sx={{ flex: '1 1 8rem', minWidth: 0, fontWeight: 600, overflowWrap: 'anywhere' }}
        >
          {name}
        </Box>
        <EntryActions name={name}>
          <Button onClick={() => setEditing(site)}>{t('app.equipment.settings.rename')}</Button>
          <Button data-move="up" disabled={up === null} onClick={() => up && void move(site, 'up', up)}>
            {t('app.equipment.settings.moveUp')}
          </Button>
          <Button data-move="down" disabled={down === null} onClick={() => down && void move(site, 'down', down)}>
            {t('app.equipment.settings.moveDown')}
          </Button>
          <ConfirmButton
            label={t('app.equipment.settings.remove')}
            confirm={t('app.equipment.settings.removeSite')}
            question={t('app.equipment.settings.removeSiteQuestion')}
            onConfirm={() =>
              void change(() => removeGroup(products, site.id), t('app.equipment.settings.siteRemoved', { name }), true)
            }
          />
        </EntryActions>
      </>
    );
  };

  return (
    <Section title={t('app.equipment.settings.sites')} status={status}>
      <Hint sx={{ mb: 1.5 }}>{t('app.equipment.settings.sitesHint')}</Hint>
      <Loaded loading={tree.loading && !tree.data} problem={tree.data ? null : tree.problem} reload={tree.reload}>
        {sites.length === 0 ? (
          <Empty title={t('app.equipment.settings.noSites')} />
        ) : (
          <Rows ref={list}>
            {sites.map((site) => (
              <li key={site.id} data-row={site.id}>
                {siteLine(site)}
              </li>
            ))}
          </Rows>
        )}
      </Loaded>
      <Button startIcon={<AddOutlined />} onClick={() => setEditing('new')} sx={{ mt: 2 }}>
        {t('app.equipment.settings.addSite')}
      </Button>
      {editing && (
        <FormDialog
          title={
            editing === 'new'
              ? t('app.equipment.settings.addSite')
              : t('app.equipment.settings.renameSite', { name: editing.label ?? '' })
          }
          submit={t(editing === 'new' ? 'app.equipment.settings.addSiteButton' : 'app.save')}
          onSubmit={(data) => (editing === 'new' ? add(data) : rename(editing, data))}
          onClose={() => setEditing(null)}
        >
          <Field
            name="label"
            label={t('app.equipment.settings.siteName')}
            defaultValue={editing === 'new' ? '' : (editing.label ?? '')}
            required
          />
        </FormDialog>
      )}
    </Section>
  );
}
