/**
 * The Catalogue's first view (M10 spec §6.3): the tree of sites, groups and items (`catalogue-tree.tsx`), and the
 * categories: each with its kind, how many items it has (retired ones and those in no place too), whether every item
 * needs a qualification (switched in Settings), its CSV download and import, and deleting it after one question, which
 * the server refuses while it has items or bookings and the row says so.
 */
import type { Problem } from '@open-scheduler/core';
import { useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { AdminList, useFocusLater } from '../../admin/list';
import { problemOf, unwrap } from '../../api/problems';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { ConfirmButton } from '../../ui/confirm-button';
import { Loaded } from '../../ui/loaded';
import type { CatalogueViewProps } from './catalogue';
import { CatalogueTree, catalogueHref, RowMenu } from './catalogue-tree';
import type { EquipmentCategory } from './data';
import { DownloadItemsButton } from './items-download';
import { type EquipmentTree, useEquipmentTree } from './tree';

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
        <h2 id={itemsId}>{t('app.equipment.admin.items')}</h2>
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
    <section className="admin-section" aria-labelledby={id}>
      <h2 id={id}>{t('app.equipment.catalogue.categories')}</h2>
      <p className="list-note" role="status" tabIndex={-1} ref={statusLine}>
        {note}
      </p>
      <div className="admin-toolbar">
        <Link className="button" to={catalogueHref(props.organization, '?category=new')}>
          {t('app.equipment.catalogue.addCategory')}
        </Link>
      </div>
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
              <>
                <Link to={catalogueHref(props.organization, `?category=${encodeURIComponent(category.id)}`)}>
                  {category.name}
                </Link>
                {category.qualificationRequired && (
                  <span className="catalogue-category-note">{t('app.equipment.catalogue.needsQualification')}</span>
                )}
                {category.archived && (
                  <span className="catalogue-category-note">{t('app.equipment.catalogue.archived')}</span>
                )}
              </>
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
            <RowMenu name={category.name}>
              {props.tree && <DownloadItemsButton key="download" category={category} tree={props.tree} />}
              <Link
                key="import"
                className="button"
                to={catalogueHref(props.organization, `?import=${encodeURIComponent(category.id)}`)}
              >
                {t('app.equipment.catalogue.importCsv')}
              </Link>
              <ConfirmButton
                key="delete"
                label={t('app.equipment.catalogue.deleteCategory')}
                confirm={t('app.equipment.catalogue.deleteCategoryConfirm')}
                question={t('app.equipment.catalogue.deleteCategoryQuestion')}
                onConfirm={() => void remove(category)}
              />
            </RowMenu>
            {refusal?.id === category.id && (
              <p className="field-error" role="alert">
                {translator.formatProblem(refusal.problem)}
              </p>
            )}
          </>
        )}
      />
    </section>
  );
}
