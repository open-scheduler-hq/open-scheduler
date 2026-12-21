/**
 * Equipment & rooms' pages (M10 spec §6.3), by the `page` its product declares. The admin's (catalogue,
 * qualifications, reports, settings) aren't here yet: they show the not-found page.
 */
import type { ComponentType } from 'react';
import type { BuiltinPageProps } from '../builtin';
import { DeskPage } from './desk';
import { FindPage } from './find';
import { MyBookingsPage } from './my-bookings';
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
  'equipment.bookings': inEquipmentWords(MyBookingsPage),
  'equipment.desk': inEquipmentWords(DeskPage),
};
