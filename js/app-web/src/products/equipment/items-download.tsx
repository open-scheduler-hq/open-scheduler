/**
 * "Download CSV" on a category's row of the Catalogue (M10 spec §6.3): the category's items as a file written in the
 * browser (`items-csv.ts`), with the category's fields as stored now, read when it's pressed. A row is matched by its
 * ID when the file is imported back, so every item must have one first: when one of the category's items has none,
 * the server gives each such item one in one write, and the category's items are read again before the file is
 * written. The IDs given are kept with the Catalogue's tree they were asked for, so pressing it again (or after its
 * menu closed) asks for nothing more; a tree the Catalogue reads again, after a change, is asked about anew. The menu
 * closes with the file saved; a refusal is a sentence under the entry, and no file is saved.
 */
import MenuItem, { type MenuItemProps } from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { saveDownload } from '@open-scheduler/elements/plugins';
import { useState } from 'react';
import { problemOf, unwrap } from '../../api/problems';
import type { ResourceOut } from '../../api/types';
import { useI18n } from '../../i18n/provider';
import { readAll } from '../../reads/pages';
import { useClients } from '../../session/session';
import type { EquipmentCategory } from './data';
import { itemsCsv } from './items-csv';
import type { EquipmentTree } from './tree';

/** The library's largest page of resources. */
const PAGE = 1000;

/** The Catalogue's trees (as read) with the IDs given since, read once: weakly, so a tree read again lets its go. */
const identifiedTrees = new WeakMap<EquipmentTree, EquipmentTree>();

/** A file name from the category's name: what a file system takes, `items` when nothing is left. */
export function fileNameOf(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, '-')
    .replace(/^[\s.-]+|[\s.-]+$/g, '')
    .slice(0, 80);
  return `${cleaned || 'items'}.csv`;
}

/** The tree with its items' IDs as `resources` (read again) have them; an item they don't name keeps its own. */
export function withIds(tree: EquipmentTree, resources: readonly ResourceOut[]): EquipmentTree {
  const ids = new Map(resources.map((resource) => [resource.id, resource.external_id]));
  const items = new Map(
    [...tree.items].map(([id, item]) => [id, ids.has(id) ? { ...item, externalId: ids.get(id) ?? null } : item]),
  );
  return { nodes: tree.nodes, items };
}

export function DownloadItemsEntry(
  props: { category: EquipmentCategory; tree: EquipmentTree; close(): void } & MenuItemProps,
) {
  // What a menu gives its entries (the focus when it opens on them) goes on to this one.
  const { category, tree: shownTree, close, ...entry } = props;
  const { t, translator, language } = useI18n();
  const { library, products } = useClients();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);

  /** The tree, once every item of the category has an ID. */
  const identified = async (): Promise<EquipmentTree> => {
    const read = shownTree;
    const known = identifiedTrees.get(read) ?? read;
    const bare = [...known.items.values()].some((item) => item.categoryId === category.id && !item.externalId);
    if (!bare) return known;
    await unwrap(
      products.POST('/v1/plugins/products/equipment/categories/{resource_type_id}/ids', {
        params: { path: { resource_type_id: category.id } },
      }),
    );
    const items = await readAll((cursor) =>
      unwrap(
        library.GET('/v1/resources', { params: { query: { resource_type_id: category.id, limit: PAGE, cursor } } }),
      ),
    );
    // Over what is known by now: another category's download may have given IDs meanwhile.
    const given = withIds(identifiedTrees.get(read) ?? read, items);
    identifiedTrees.set(read, given);
    return given;
  };

  const download = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      const tree = await identified();
      const type = await unwrap(
        library.GET('/v1/resource-types/{resource_type_id}', { params: { path: { resource_type_id: category.id } } }),
      );
      const csv = itemsCsv({ id: category.id, fields: type.field_defs }, tree, t, language);
      saveDownload(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }), fileNameOf(category.name));
      close();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <MenuItem {...entry} disabled={busy} onClick={() => void download()}>
        {t('app.equipment.csv.download')}
      </MenuItem>
      {refusal && (
        <Typography component="li" role="none" variant="body2" sx={{ px: 1.25, py: 0.75, maxWidth: '20rem' }}>
          <Typography component="span" role="alert" variant="body2" sx={{ color: 'error.main' }}>
            {translator.formatProblem(refusal)}
          </Typography>
        </Typography>
      )}
    </>
  );
}
