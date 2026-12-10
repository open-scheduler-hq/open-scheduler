/**
 * `@open-scheduler/elements/fields`: the booking form's field editors (M5 spec §5) without Bryntum or an element, for
 * a host's own forms that edit custom field values, such as an admin screen's resource (M7 part H1 plan, decision
 * 11): a plugin's editor from the registry, else the core type's, else the JSON fallback, as the form uses them.
 */
export {
  buildField,
  CORE_TYPES as CORE_FIELD_TYPES,
  type CoreType as CoreFieldType,
  type FieldOptions,
  type FieldSlot,
} from './form/fields';
export type { ImageFiles } from './form/image-editor';
