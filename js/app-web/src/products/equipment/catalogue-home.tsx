/**
 * The Catalogue's first view (M10 spec §6.3): the tree of sites, groups and items (`catalogue-tree.tsx`), and the
 * categories, with an item's or a category's dialog over them. What a dialog did is said over the list it belongs to,
 * and the focus goes to its row there. Each category has its kind, how many items it has (retired ones and those in no
 * place too), whether every item needs a qualification (switched in Settings), its CSV download and import, its booking
 * link, and deleting it after one question, which the server refuses while it has items or bookings and the row says so.
 */

import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { type RefObject, useId, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { AdminList, ConfirmEntry, RowRefusal, useFocusLater } from '../../admin/list';
import { StatusLine } from '../../admin/status-line';
import { problemOf, unwrap } from '../../api/problems';
import { useI18n } from '../../i18n/provider';
import { type DialogAddress, useQueryDialog } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { Beside } from '../../ui/beside';
import { useFocusRow } from '../../ui/focus-row';
import { Loaded } from '../../ui/loaded';
import { MenuButton } from '../../ui/menu-button';
import { BookingLinkDialog, targetKey, targetOf } from './booking-links';
import type { CatalogueViewProps } from './catalogue';
import { CatalogueTree } from './catalogue-tree';
import { CategoryDialog, NewCategoryDialog } from './category-form';
import type { EquipmentCategory } from './data';
import { type AddedCategory, ItemDialog } from './item-form';
import { DownloadItemsEntry } from './items-download';
import { ItemTile } from './parts';
import { type EquipmentTree, useEquipmentTree } from './tree';
import { catalogueHref } from './view';

/** What was done last, said over the list it was done to. */
export interface Said {
  text: string | null;
  say(text: string | null): void;
  line: RefObject<HTMLParagraphElement | null>;
}

function useSaid(): Said {
  const [text, say] = useState<string | null>(null);
  const line = useRef<HTMLParagraphElement>(null);
  return { text, say, line };
}

export function CatalogueHome(props: CatalogueViewProps) {
  const { t } = useI18n();
  const tree = useEquipmentTree(props.workspace, props.data);
  const itemsId = useId();
  const place = useSearchParams()[0].get('place');
  // A category in the same address goes with the item: one dialog at a time, and its end is the list.
  const item = useQueryDialog('item', ['place', 'category']);
  const category = useQueryDialog('category');
  const link = useQueryDialog('link', ['item', 'category']);
  const linked = link.value === null ? null : targetOf(link.value, props.data, (id) => tree.data?.items.get(id)?.name);
  const linkedCategory = linked?.kind === 'item' ? tree.data?.items.get(linked.id)?.categoryId : linked?.id;
  const items = useSaid();
  const categories = useSaid();
  const focusItem = useFocusRow(tree.data, items.line);
  const focusCategory = useFocusRow(props.data, categories.line);
  // A category added from an item's dialog: another dialog over it, and then the item's category.
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<AddedCategory | null>(null);
  const changed = (sites: boolean) => {
    // Equipment's data read again reads the tree again with it.
    if (sites && props.reload) props.reload();
    else tree.reload();
  };
  return (
    <Beside>
      <section aria-labelledby={itemsId}>
        <Typography variant="h2" id={itemsId} sx={{ mb: 1.5 }}>
          {t('app.equipment.admin.items')}
        </Typography>
        <Loaded loading={tree.loading} problem={tree.problem} reload={tree.reload} kept={tree.data !== undefined}>
          {tree.data && (
            <CatalogueTree
              organization={props.organization}
              workspace={props.workspace}
              data={props.data}
              tree={tree.data}
              item={item}
              link={link}
              said={items}
              changed={changed}
            />
          )}
        </Loaded>
      </section>
      <Categories {...props} tree={tree.data} category={category} link={link} said={categories} />
      {linked && (
        <BookingLinkDialog
          key={link.value}
          target={linked}
          categoryApproval={props.data.allCategories.find((one) => one.id === linkedCategory)?.approval ?? false}
          onClose={link.close}
        />
      )}
      {!linked && item.value !== null && (
        <ItemDialog
          key={item.value}
          view={props}
          tree={tree}
          id={item.value}
          place={place}
          added={adding ? null : added}
          onAddCategory={() => setAdding(true)}
          onClose={() => {
            item.close();
            setAdded(null);
          }}
          onDone={(text, id, marked) => {
            items.say(text);
            focusItem(id);
            // Its mark is in Equipment's data; the tree is read again with it.
            changed(marked);
          }}
        />
      )}
      {/* One dialog at a time, whatever an address names; a new category alone goes over an item's. */}
      {(adding || (item.value === null && category.value === 'new')) && (
        <NewCategoryDialog
          onClose={adding ? () => setAdding(false) : category.close}
          onMade={(made) => {
            categories.say(t('app.equipment.catalogue.categoryAdded', { name: made.name }));
            if (adding) setAdded(made);
            else focusCategory(made.id);
            props.reload?.();
          }}
        />
      )}
      {item.value === null && category.value !== null && category.value !== 'new' && (
        <CategoryDialog
          key={category.value}
          view={props}
          id={category.value}
          onClose={category.close}
          onDone={(text, changed) => {
            categories.say(text);
            if (!changed || !category.value) return;
            focusCategory(category.value);
            props.reload?.();
          }}
        />
      )}
    </Beside>
  );
}

function Categories(
  props: CatalogueViewProps & {
    tree: EquipmentTree | undefined;
    category: DialogAddress;
    link: DialogAddress;
    said: Said;
  },
) {
  const { t, translator } = useI18n();
  const { products } = useClients();
  const id = useId();
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const { text, say, line } = props.said;
  const later = useFocusLater();
  const counts = new Map<string, number>();
  for (const item of props.tree?.items.values() ?? []) {
    counts.set(item.categoryId, (counts.get(item.categoryId) ?? 0) + 1);
  }

  const remove = async (category: EquipmentCategory) => {
    say(null);
    setRefusal(null);
    try {
      await unwrap(
        products.DELETE('/v1/plugins/products/equipment/categories/{resource_type_id}', {
          params: { path: { resource_type_id: category.id } },
        }),
      );
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (found.problem.status !== 404) {
        setRefusal({ id: category.id, problem: found.problem });
        return;
      }
    }
    say(t('app.equipment.catalogue.categoryDeleted', { name: category.name }));
    later(() => line.current?.focus());
    props.reload?.();
  };

  return (
    <section aria-labelledby={id}>
      <Typography variant="h2" id={id} sx={{ mb: 1.5 }}>
        {t('app.equipment.catalogue.categories')}
      </Typography>
      <StatusLine ref={line}>{text}</StatusLine>
      <Button component={Link} {...props.category.link('new')}>
        {t('app.equipment.catalogue.addCategory')}
      </Button>
      <AdminList<EquipmentCategory>
        caption={t('app.equipment.catalogue.categories')}
        empty={t('app.equipment.catalogue.noCategories')}
        rows={props.data.allCategories}
        rowKey={(category) => category.id}
        columns={[
          {
            key: 'name',
            label: t('app.equipment.catalogue.name'),
            cell: (category) => (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                <ItemTile name="" categories={props.data.allCategories} category={category.id} size={32} />
                <span>
                  <MuiLink
                    component={Link}
                    {...props.category.link(category.id)}
                    sx={{ color: 'text.primary', fontWeight: 550 }}
                  >
                    {category.name}
                  </MuiLink>
                  {[
                    category.qualificationRequired && t('app.equipment.catalogue.needsQualification'),
                    category.archived && t('app.equipment.catalogue.archived'),
                  ].map(
                    (words) =>
                      words && (
                        <Typography
                          key={words}
                          component="span"
                          variant="body2"
                          sx={{ display: 'block', color: 'text.secondary' }}
                        >
                          {words}
                        </Typography>
                      ),
                  )}
                </span>
              </Box>
            ),
          },
          {
            key: 'kind',
            label: t('app.equipment.catalogue.kind'),
            cell: (category) => t(`app.equipment.catalogue.kind.${category.preset}`),
          },
          {
            key: 'items',
            label: t('app.equipment.catalogue.count'),
            cell: (category) =>
              props.tree ? t('app.equipment.catalogue.itemCount', { count: counts.get(category.id) ?? 0 }) : '',
          },
        ]}
        actions={(category) => (
          <>
            <MenuButton label={t('app.admin.actions')} ariaLabel={t('app.admin.actionsFor', { name: category.name })}>
              {(close) => [
                props.tree && <DownloadItemsEntry key="download" category={category} tree={props.tree} close={close} />,
                <MenuItem
                  key="import"
                  component={Link}
                  to={catalogueHref(props.organization, `?import=${encodeURIComponent(category.id)}`)}
                  onClick={close}
                >
                  {t('app.equipment.catalogue.importCsv')}
                </MenuItem>,
                !category.archived && (
                  <MenuItem
                    key="link"
                    component={Link}
                    {...props.link.link(targetKey({ kind: 'category', id: category.id }))}
                    onClick={close}
                  >
                    {t('app.equipment.links.action')}
                  </MenuItem>
                ),
                <ConfirmEntry
                  key="delete"
                  label={t('app.equipment.catalogue.deleteCategory')}
                  confirm={t('app.equipment.catalogue.deleteCategoryConfirm')}
                  question={t('app.equipment.catalogue.deleteCategoryQuestion')}
                  blocked={
                    counts.get(category.id)
                      ? t('app.equipment.catalogue.deleteCategoryItems', { count: counts.get(category.id) ?? 0 })
                      : undefined
                  }
                  onConfirm={() => void remove(category)}
                  close={close}
                />,
              ]}
            </MenuButton>
            {refusal?.id === category.id && <RowRefusal>{translator.formatProblem(refusal.problem)}</RowRefusal>}
          </>
        )}
      />
    </section>
  );
}
