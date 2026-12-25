/**
 * The sites in Equipment's Settings (M10 spec §6.2, §6.3): the top groups of Equipment's tree in its order, added,
 * renamed, moved up and down among themselves, and removed when empty (the server refuses a site with entries in it
 * and says how many). What is inside a site is arranged in the Catalogue.
 */
import { useState } from 'react';
import { RowActions } from '../../admin/list';
import { formProblem } from '../../admin/refusal';
import { unwrap } from '../../api/problems';
import type { ApiState } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { ConfirmButton } from '../../ui/confirm-button';
import { Field } from '../../ui/field';
import { Form } from '../../ui/form';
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

const labelOf = (data: FormData) => String(data.get('label') ?? '').trim();

export function SitesSection(props: { workspace: string; tree: ApiState<EquipmentTree> }) {
  const { t } = useI18n();
  const { library, products } = useClients();
  const status = useStatus();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [added, setAdded] = useState(0);
  const { tree } = props;
  const nodes = tree.data?.nodes ?? [];
  const sites = nodes.filter((node) => node.parentId === null && node.resourceId === null);

  /** One change, then the tree read again; a refusal is said as a sentence. */
  const change = async (work: () => Promise<unknown>, done: string, focus: boolean) => {
    status.say(null);
    try {
      await work();
    } catch (error) {
      status.refuse(error);
      tree.reload();
      return;
    }
    status.say(done, focus);
    tree.reload();
  };

  const named = (data: FormData) => {
    const label = labelOf(data);
    if (!label) throw formProblem([{ path: ['label'], code: 'app.equipment.settings.nameRequired' }]);
    return label;
  };

  const add = async (data: FormData) => {
    const label = named(data);
    status.say(null);
    await addGroup(library, props.workspace, null, label);
    setAdded((value) => value + 1);
    status.say(t('app.equipment.settings.siteAdded', { name: label }));
    tree.reload();
  };

  const rename = async (site: EquipmentNode, data: FormData) => {
    const label = named(data);
    status.say(null);
    await renameGroup(library, site.id, label);
    setRenaming(null);
    status.say(t('app.equipment.settings.siteRenamed', { name: label }), true);
    tree.reload();
  };

  const move = (site: EquipmentNode, place: { parent_id: null; position: number }) =>
    change(
      () => unwrap(library.PATCH('/v1/nodes/{node_id}', { params: { path: { node_id: site.id } }, body: place })),
      t('app.equipment.settings.siteMoved', { name: site.label ?? '' }),
      false,
    );

  return (
    <Section title={t('app.equipment.settings.sites')} status={status}>
      <p className="field-hint">{t('app.equipment.settings.sitesHint')}</p>
      <Loaded loading={tree.loading && !tree.data} problem={tree.data ? null : tree.problem} reload={tree.reload}>
        {sites.length === 0 ? (
          <p className="admin-empty">{t('app.equipment.settings.noSites')}</p>
        ) : (
          <ul className="equipment-sites">
            {sites.map((site) => {
              const name = site.label ?? '';
              const up = siteMove(nodes, site.id, 'up');
              const down = siteMove(nodes, site.id, 'down');
              return (
                <li key={site.id}>
                  <span className="equipment-site-name">{name}</span>
                  <RowActions name={name}>
                    <button key="rename" type="button" className="button" onClick={() => setRenaming(site.id)}>
                      {t('app.equipment.settings.rename')}
                    </button>
                    <button
                      key="up"
                      type="button"
                      className="button"
                      disabled={up === null}
                      onClick={() => up && void move(site, up)}
                    >
                      {t('app.equipment.settings.moveUp')}
                    </button>
                    <button
                      key="down"
                      type="button"
                      className="button"
                      disabled={down === null}
                      onClick={() => down && void move(site, down)}
                    >
                      {t('app.equipment.settings.moveDown')}
                    </button>
                    <ConfirmButton
                      key="remove"
                      label={t('app.equipment.settings.remove')}
                      confirm={t('app.equipment.settings.removeSite')}
                      question={t('app.equipment.settings.removeSiteQuestion')}
                      onConfirm={() =>
                        void change(
                          () => removeGroup(products, site.id),
                          t('app.equipment.settings.siteRemoved', { name }),
                          true,
                        )
                      }
                    />
                  </RowActions>
                  {renaming === site.id && (
                    <Form
                      label={t('app.equipment.settings.renameSite', { name })}
                      submit={t('app.save')}
                      onSubmit={(data) => rename(site, data)}
                      actions={
                        <button type="button" className="button" onClick={() => setRenaming(null)}>
                          {t('app.cancel')}
                        </button>
                      }
                    >
                      <Field name="label" label={t('app.equipment.settings.siteName')} defaultValue={name} required />
                    </Form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Loaded>
      <Form
        key={added}
        label={t('app.equipment.settings.addSite')}
        submit={t('app.equipment.settings.addSite')}
        onSubmit={add}
      >
        <Field name="label" label={t('app.equipment.settings.newSite')} required />
      </Form>
    </Section>
  );
}
