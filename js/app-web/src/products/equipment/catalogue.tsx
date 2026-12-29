/**
 * The Catalogue (M10 spec §6.3), for Equipment's admins: the tree of items and the categories, with a dialog over them
 * for each item (`?item=<id>|new`) and category (`?category=<id>|new`). Importing a CSV file and QR sheets are views of
 * their own: a product page has no sub-path, so they are in its query too, `?import=<category id>|all` and
 * `?qr=<node id>|all`. Each view reads the rest of its query itself. Back is the browser's back.
 */
import { useSearchParams } from 'react-router';
import { useI18n } from '../../i18n/provider';
import { Loaded } from '../../ui/loaded';
import { Page, Readable } from '../../ui/page';
import type { BuiltinPageProps } from '../builtin';
import { InEquipmentZone } from './book';
import { CatalogueHome } from './catalogue-home';
import { type EquipmentData, useEquipment } from './data';
import { ImportView } from './import';
import { QrView } from './qr';

/** What each of the Catalogue's views gets. */
export interface CatalogueViewProps {
  organization: string;
  workspace: string;
  data: EquipmentData;
  /** Read Equipment's data again, after a change to its categories or sites; its views stay while it's read. */
  reload?(): void;
}

export function CataloguePage(props: BuiltinPageProps) {
  const equipment = useEquipment(props.workspace);
  const { t } = useI18n();
  const [search] = useSearchParams();
  const view = search.has('import') ? 'import' : search.has('qr') ? 'qr' : 'home';
  const titles = { home: props.title, import: t('app.equipment.admin.import'), qr: t('app.equipment.admin.qr') };
  return (
    // Its own page for each view: the focus goes to its heading.
    <Page key={view} wide title={titles[view]}>
      <Readable>
        <Loaded
          loading={equipment.loading}
          problem={equipment.problem}
          reload={equipment.reload}
          kept={equipment.data !== undefined}
        >
          {equipment.data && (
            <InEquipmentZone zone={equipment.data.zone}>
              <CatalogueView
                organization={props.organization}
                workspace={props.workspace}
                data={equipment.data}
                reload={equipment.reload}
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
  if (search.has('import')) return <ImportView {...props} />;
  if (search.has('qr')) return <QrView {...props} />;
  return <CatalogueHome {...props} />;
}
