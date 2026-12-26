/**
 * Settings (M10 spec §6.2, §6.3), for Equipment's admins: the opening hours with their public holidays and closed days,
 * the sites and the categories; a category's rules and opening hours (`?category=<id>`) and an item's own
 * (`?item=<id>`). Each section saves on its own and reads again afterwards, so it shows what is stored. Limits,
 * opening hours and the qualification mark go through the plugin; a category's step, approval and hand-over through
 * the core's booking type (only those, never its rules); its limit per person is a quota. Back is the browser's back.
 */
import ChevronRightOutlined from '@mui/icons-material/ChevronRightOutlined';
import MuiLink from '@mui/material/Link';
import { Link, useSearchParams } from 'react-router';
import type { ApiState } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { Rows } from '../../reads/rows';
import { Empty } from '../../ui/empty';
import { Hint } from '../../ui/hint';
import { Loaded } from '../../ui/loaded';
import { Page } from '../../ui/page';
import { Across, SettingsColumns } from '../../ui/settings-columns';
import type { BuiltinPageProps } from '../builtin';
import { Section, useStatus } from '../parts/section';
import { InEquipmentZone } from './book';
import { type EquipmentData, useEquipment } from './data';
import { ItemTile } from './parts';
import { CategorySettings } from './settings-category';
import { OpeningHoursSection } from './settings-hours';
import { ItemSettings } from './settings-item';
import { SitesSection } from './settings-sites';
import { type EquipmentTree, useEquipmentTree } from './tree';

/** What each of Settings' views gets. */
export interface SettingsViewProps {
  workspace: string;
  data: EquipmentData;
  tree: ApiState<EquipmentTree>;
  /** Read Equipment's categories again (a category's mark changed). */
  reload(): void;
}

export function SettingsPage(props: BuiltinPageProps) {
  const equipment = useEquipment(props.workspace);
  const { data } = equipment;
  return (
    <Page wide title={props.title}>
      <Loaded loading={equipment.loading && !data} problem={data ? null : equipment.problem} reload={equipment.reload}>
        {data && (
          <InEquipmentZone zone={data.zone}>
            <SettingsView workspace={props.workspace} data={data} reload={equipment.reload} />
          </InEquipmentZone>
        )}
      </Loaded>
    </Page>
  );
}

function SettingsView(props: Omit<SettingsViewProps, 'tree'>) {
  const [search] = useSearchParams();
  const tree = useEquipmentTree(props.workspace, props.data);
  const item = search.get('item');
  const category = search.get('category');
  if (item !== null) return <ItemSettings {...props} tree={tree} id={item} />;
  if (category !== null) return <CategorySettings {...props} tree={tree} id={category} />;
  return (
    <SettingsColumns>
      <Across>
        <OpeningHoursSection zone={props.data.zone} />
      </Across>
      <SitesSection workspace={props.workspace} tree={tree} />
      <CategoriesSection data={props.data} />
    </SettingsColumns>
  );
}

function CategoriesSection(props: { data: EquipmentData }) {
  const { t } = useI18n();
  const status = useStatus();
  const categories = props.data.allCategories;
  return (
    <Section title={t('app.equipment.settings.categories')} status={status}>
      <Hint sx={{ mb: 1.5 }}>{t('app.equipment.settings.categoriesHint')}</Hint>
      {categories.length === 0 ? (
        <Empty title={t('app.equipment.settings.noCategories')} />
      ) : (
        <Rows>
          {categories.map((category) => (
            <li key={category.id}>
              <ItemTile name={category.name} categories={categories} category={category.id} size={36} />
              <MuiLink
                component={Link}
                to={{ search: `?${new URLSearchParams({ category: category.id })}` }}
                sx={{
                  display: 'flex',
                  flex: '1 1 0',
                  gap: 1,
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  minWidth: 0,
                  fontWeight: 600,
                  color: 'text.primary',
                  overflowWrap: 'anywhere',
                }}
              >
                {category.archived
                  ? t('app.equipment.settings.archivedCategory', { name: category.name })
                  : category.name}
                <ChevronRightOutlined aria-hidden fontSize="small" sx={{ color: 'text.secondary' }} />
              </MuiLink>
            </li>
          ))}
        </Rows>
      )}
    </Section>
  );
}
