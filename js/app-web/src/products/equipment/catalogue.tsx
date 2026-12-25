/**
 * The Catalogue (M10 spec §6.3), for Equipment's admins: the tree of items, the categories and their fields, importing
 * a CSV file and QR sheets. A product page has no sub-path, so its views are named in its query: `?item=<id>|new`,
 * `?category=<id>|new`, `?import=<category id>`, `?qr=<node id>|all`; without any, the tree and the categories. Each
 * view reads the rest of its query itself. Back is the browser's back.
 */
import { useSearchParams } from 'react-router';
import { Loaded } from '../../ui/loaded';
import { Page, Readable } from '../../ui/page';
import type { BuiltinPageProps } from '../builtin';
import { InEquipmentZone } from './book';
import { CatalogueHome } from './catalogue-home';
import { CategoryForm } from './category-form';
import { type EquipmentData, useEquipment } from './data';
import { ImportView } from './import';
import { ItemForm } from './item-form';
import { QrView } from './qr';

/** What each of the Catalogue's views gets. */
export interface CatalogueViewProps {
  organization: string;
  workspace: string;
  data: EquipmentData;
  /** Read Equipment's data again, after a change to its categories or sites; its views stay while it's read. */
  reload?(): void;
  /** Whether Equipment's data is being read again: a category just added isn't in `data` until it is. */
  reloading?: boolean;
}

export function CataloguePage(props: BuiltinPageProps) {
  const equipment = useEquipment(props.workspace);
  return (
    <Page wide title={props.title}>
      <Readable>
        <Loaded loading={equipment.loading && !equipment.data} problem={equipment.problem} reload={equipment.reload}>
          {equipment.data && (
            <InEquipmentZone zone={equipment.data.zone}>
              <CatalogueView
                organization={props.organization}
                workspace={props.workspace}
                data={equipment.data}
                reload={equipment.reload}
                reloading={equipment.loading}
              />
            </InEquipmentZone>
          )}
        </Loaded>
      </Readable>
    </Page>
  );
}

function CatalogueView(props: CatalogueViewProps) {
  const [search] = useSearchParams();
  if (search.has('item')) return <ItemForm {...props} />;
  if (search.has('category')) return <CategoryForm {...props} />;
  if (search.has('import')) return <ImportView {...props} />;
  if (search.has('qr')) return <QrView {...props} />;
  return <CatalogueHome {...props} />;
}
