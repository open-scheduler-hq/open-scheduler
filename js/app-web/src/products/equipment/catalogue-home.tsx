/**
 * The Catalogue's first view (M10 spec §6.3): the tree of sites, groups and items (`catalogue-tree.tsx`), and the
 * categories: each with its kind, how many items it has (retired ones and those in no place too), whether every item
 * needs a qualification (switched in Settings), its CSV download and import, and deleting it after one question, which
 * the server refuses while it has items or bookings and the row says so.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { AdminList, ConfirmEntry, RowRefusal, useFocusLater } from '../../admin/list';
import { StatusLine } from '../../admin/status-line';
import { problemOf, unwrap } from '../../api/problems';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Loaded } from '../../ui/loaded';
import { MenuButton } from '../../ui/menu-button';
import type { CatalogueViewProps } from './catalogue';
import { CatalogueTree } from './catalogue-tree';
import type { EquipmentCategory } from './data';
import { DownloadItemsEntry } from './items-download';
import { ItemTile } from './parts';
import { type EquipmentTree, useEquipmentTree } from './tree';
import { catalogueHref } from './view';

export function CatalogueHome(props: CatalogueViewProps) {
  const { t } = useI18n();
  const tree = useEquipmentTree(props.workspace, props.data);
  const itemsId = useId();
  const changed = (sites: boolean) => {
    // Equipment's data read again reads the tree again with it.
    if (sites && props.reload) props.reload();
    else tree.reload();
  };
  return (
    <>
      <section aria-labelledby={itemsId}>
        <Typography variant="h2" id={itemsId} sx={{ mb: 1.5 }}>
          {t('app.equipment.admin.items')}
        </Typography>
        <Loaded loading={tree.loading && !tree.data} problem={tree.problem} reload={tree.reload}>
          {tree.data && (
            <CatalogueTree
              organization={props.organization}
              workspace={props.workspace}
              data={props.data}
              tree={tree.data}
              changed={changed}
            />
          )}
        </Loaded>
      </section>
      <Categories {...props} tree={tree.data} />
    </>
  );
}

function Categories(props: CatalogueViewProps & { tree: EquipmentTree | undefined }) {
  const { t, translator } = useI18n();
  const { products } = useClients();
  const id = useId();
  const [note, setNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const counts = new Map<string, number>();
  for (const item of props.tree?.items.values() ?? []) {
    counts.set(item.categoryId, (counts.get(item.categoryId) ?? 0) + 1);
  }

  const remove = async (category: EquipmentCategory) => {
    setNote(null);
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
    setNote(t('app.equipment.catalogue.categoryDeleted', { name: category.name }));
    later(() => statusLine.current?.focus());
    props.reload?.();
  };

  return (
    <Box component="section" aria-labelledby={id} sx={{ mt: 5 }}>
      <Typography variant="h2" id={id} sx={{ mb: 1.5 }}>
        {t('app.equipment.catalogue.categories')}
      </Typography>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Button component={Link} to={catalogueHref(props.organization, '?category=new')}>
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
                    to={catalogueHref(props.organization, `?category=${encodeURIComponent(category.id)}`)}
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
    </Box>
  );
}
