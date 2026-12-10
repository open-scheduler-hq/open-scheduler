/**
 * A resource's tooltip on the timeline (M8 spec §6.1; part E plan decision 18): its name, its first picture and its
 * other fields with values, in its type's order. The picture comes as a `blob:` URL the element made with its API
 * client (an `<img>` can't send a bearer token); until it's there, the tooltip has none.
 */
import { fieldValueText, type Resource, type ResourceType } from '@open-scheduler/core';

export interface ResourceTipDeps {
  locale: string;
  encode: (text: string) => string;
  /** Users' and groups' names by `kind:id`, for `principals` fields. */
  names?: ReadonlyMap<string, string>;
}

function typeOf(resource: Resource, types: readonly ResourceType[]): ResourceType | undefined {
  return types.find((type) => type.id === resource.resource_type_id);
}

/** The file id of the resource's first `image` field that has one. */
export function resourcePicture(resource: Resource, types: readonly ResourceType[]): string | undefined {
  for (const def of typeOf(resource, types)?.field_defs ?? []) {
    const value = resource.fields?.[def.key];
    if (def.type === 'image' && typeof value === 'string' && value !== '') return value;
  }
  return undefined;
}

export function resourceTooltipHtml(
  resource: Resource,
  types: readonly ResourceType[],
  deps: ResourceTipDeps,
  pictureUrl?: string | null,
): string {
  const { encode, locale, names } = deps;
  const parts = [`<div class="os-resource-tip-name">${encode(resource.name)}</div>`];
  if (pictureUrl?.startsWith('blob:')) {
    parts.push(`<img class="os-resource-tip-picture" src="${encode(pictureUrl)}" alt="">`);
  }
  const rows: string[] = [];
  for (const def of typeOf(resource, types)?.field_defs ?? []) {
    if (def.type === 'image') continue;
    const text = fieldValueText(def, resource.fields?.[def.key], locale, names);
    if (text !== '') rows.push(`<dt>${encode(def.label)}</dt><dd>${encode(text)}</dd>`);
  }
  if (rows.length > 0) parts.push(`<dl class="os-resource-tip-fields">${rows.join('')}</dl>`);
  return `<div class="os-resource-tip">${parts.join('')}</div>`;
}
