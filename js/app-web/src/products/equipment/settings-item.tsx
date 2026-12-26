/**
 * An item's own settings in Equipment's Settings (`?item=<id>`, M10 spec §6.2, §3.7): its booking limits, its
 * category's or its own (rules of its category's booking type limited to it), and its opening hours, its category's
 * or its own. Its details, picture and place are the Catalogue's.
 */
import { useI18n } from '../../i18n/provider';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { SettingsColumns } from '../../ui/settings-columns';
import type { EquipmentCategory } from './data';
import type { SettingsViewProps } from './settings';
import { useBookingType } from './settings-category';
import { OwnHoursSection } from './settings-own-hours';
import { ItemLimitsSection } from './settings-rules';
import type { EquipmentItem } from './tree';
import { BackTo, ViewLead } from './view';

export function ItemSettings(props: SettingsViewProps & { id: string }) {
  const { t } = useI18n();
  const { tree } = props;
  const item = tree.data?.items.get(props.id);
  const category = item && props.data.allCategories.find((found) => found.id === item.categoryId);
  return (
    <Loaded loading={tree.loading && !tree.data} problem={tree.data ? null : tree.problem} reload={tree.reload}>
      {item && category ? (
        <ItemView item={item} category={category} reloadTree={tree.reload} />
      ) : (
        <>
          <BackTo to="?">{t('app.equipment.settings.allSettings')}</BackTo>
          <Notice kind="info">{t('app.equipment.settings.noItem')}</Notice>
        </>
      )}
    </Loaded>
  );
}

/** `reloadTree`: read Equipment's tree again, whose items' calendars say which have opening hours of their own. */
function ItemView(props: { item: EquipmentItem; category: EquipmentCategory; reloadTree(): void }) {
  const { t } = useI18n();
  const { item, category } = props;
  const type = useBookingType(category.bookingType);
  return (
    <>
      <ViewLead
        title={t('app.equipment.settings.ofItem', { name: item.name, category: category.name })}
        back={t('app.equipment.settings.toCategory', { name: category.name })}
        to={`?${new URLSearchParams({ category: category.id })}`}
      />
      <SettingsColumns>
        <div>
          <Loaded loading={type.loading && !type.data} problem={type.data ? null : type.problem} reload={type.reload}>
            {type.data && <ItemLimitsSection item={item} type={type.data} reload={type.reload} />}
          </Loaded>
        </div>
        <OwnHoursSection of={{ item: item.id }} onSaved={props.reloadTree} />
      </SettingsColumns>
    </>
  );
}
