/**
 * Equipment & rooms' pages (M10 spec §6.3), by the `page` its product declares: everyone's (Find & book, Rooms, My
 * bookings), the desk's (Today at the desk) and the admin's (Catalogue, Qualifications, Reports, Settings). Which ones
 * a person sees, the product's declared permissions decide; each speaks of items, categories and sites (§9).
 */
import type { ComponentType } from 'react';
import type { BuiltinPageProps } from '../builtin';
import { CataloguePage } from './catalogue';
import { DeskPage } from './desk';
import { FindPage } from './find';
import { MyBookingsPage } from './my-bookings';
import { QualificationsPage } from './qualifications';
import { ReportsPage } from './reports';
import { RoomsPage } from './rooms';
import { SettingsPage } from './settings';
import { EquipmentWords } from './words';

const inEquipmentWords = (Body: ComponentType<BuiltinPageProps>) =>
  function EquipmentPage(props: BuiltinPageProps) {
    return (
      <EquipmentWords>
        <Body {...props} />
      </EquipmentWords>
    );
  };

export const EQUIPMENT_PAGES: Readonly<Record<string, ComponentType<BuiltinPageProps>>> = {
  'equipment.home': inEquipmentWords(FindPage),
  'equipment.calendar': inEquipmentWords(RoomsPage),
  'equipment.bookings': inEquipmentWords(MyBookingsPage),
  'equipment.desk': inEquipmentWords(DeskPage),
  'equipment.catalogue': inEquipmentWords(CataloguePage),
  'equipment.qualifications': inEquipmentWords(QualificationsPage),
  'equipment.reports': inEquipmentWords(ReportsPage),
  'equipment.settings': inEquipmentWords(SettingsPage),
};
