/**
 * Equipment & rooms' pages (M10 spec §6.3), by the `page` its product declares: everyone's (Find & book, Rooms, My
 * bookings), the desk's (Today at the desk, All bookings) and the admin's (Catalogue, Qualifications, Reports,
 * Settings). Which ones a person sees, the product's declared permissions decide; each speaks of items, categories and
 * sites (§9).
 */
import type { ComponentType } from 'react';
import { areaOf } from '../../routing/area';
import { pagesOf } from '../../routing/on-demand';
import type { BuiltinPageProps } from '../builtin';
import { EquipmentWords } from './words';

/** The script of everyone's pages: it comes when one is opened, or ahead of that (../ahead.ts). */
export const EQUIPMENT = areaOf(() => import('./everyone'));

const everyone = pagesOf(EQUIPMENT, { wide: true });
/** The desk's and the admin's. */
const manage = pagesOf(() => import('./manage'), { wide: true });

const inEquipmentWords = (Body: ComponentType<BuiltinPageProps>) =>
  function EquipmentPage(props: BuiltinPageProps) {
    return (
      <EquipmentWords>
        <Body {...props} />
      </EquipmentWords>
    );
  };

export const EQUIPMENT_PAGES: Readonly<Record<string, ComponentType<BuiltinPageProps>>> = {
  'equipment.home': inEquipmentWords(everyone((pages) => pages.FindPage)),
  'equipment.calendar': inEquipmentWords(everyone((pages) => pages.RoomsPage)),
  'equipment.bookings': inEquipmentWords(everyone((pages) => pages.MyBookingsPage)),
  'equipment.desk': inEquipmentWords(manage((pages) => pages.DeskPage)),
  'equipment.all': inEquipmentWords(manage((pages) => pages.AllBookingsPage)),
  'equipment.catalogue': inEquipmentWords(manage((pages) => pages.CataloguePage)),
  'equipment.qualifications': inEquipmentWords(manage((pages) => pages.QualificationsPage)),
  'equipment.reports': inEquipmentWords(manage((pages) => pages.ReportsPage)),
  'equipment.settings': inEquipmentWords(manage((pages) => pages.SettingsPage)),
};
