/**
 * A resource's tooltip on the timeline (M8 spec §6.1): its name, what a plugin says under it, its first picture and its
 * other fields with values, in its type's order. The picture comes as a `blob:` URL the element made with its API
 * client (an `<img>` can't send a bearer token); until it's there, the tooltip has none.
 */
import { fieldValueText, type Resource, type ResourceType, type Timeline } from '@open-scheduler/core';

export interface ResourceTipDeps {
  locale: string;
  encode: (text: string) => string;
  /** Users', groups' and resources' names by `kind:id`, for `principals` and `resource` fields. */
  names?: ReadonlyMap<string, string>;
  /** What a plugin says under the name (`resourceNote`): its row may have too little room for all of it. */
  note?: string;
}

function typeOf(resource: Resource, types: readonly ResourceType[]): ResourceType | undefined {
  return types.find((type) => type.id === resource.resource_type_id);
}

/**
 * The names of the users and groups the resources' `principals` fields name, by `kind:id`, as the timeline read gives
 * them (M8 spec §2.1), and of the timeline's resources, for the `resource` fields that name one of them.
 */
export function principalNames(read: {
  readonly users?: Pick<Timeline['users'][number], 'id' | 'display_name'>[];
  readonly groups?: Pick<NonNullable<Timeline['groups']>[number], 'id' | 'name'>[];
  readonly resources?: Pick<Timeline['resources'][number], 'id' | 'name'>[];
}): Map<string, string> {
  const names = new Map<string, string>();
  for (const user of read.users ?? []) names.set(`user:${user.id}`, user.display_name);
  for (const group of read.groups ?? []) names.set(`group:${group.id}`, group.name);
  for (const resource of read.resources ?? []) names.set(`resource:${resource.id}`, resource.name);
  return names;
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
  const { encode, locale, names, note } = deps;
  const parts = [`<div class="os-resource-tip-name">${encode(resource.name)}</div>`];
  if (note) parts.push(`<div class="os-resource-tip-note">${encode(note)}</div>`);
  if (pictureUrl?.startsWith('blob:')) {
    parts.push(`<img class="os-resource-tip-picture" src="${encode(pictureUrl)}" alt="">`);
  }
  const rows: string[] = [];
  for (const def of typeOf(resource, types)?.field_defs ?? []) {
    if (def.type === 'image') continue;
    const text = fieldValueText(def, resource.fields?.[def.key], locale, names);
    if (text !== '') rows.push(`<dt>${encode(def.label || def.key)}</dt><dd>${encode(text)}</dd>`);
  }
  if (rows.length > 0) parts.push(`<dl class="os-resource-tip-fields">${rows.join('')}</dl>`);
  return `<div class="os-resource-tip">${parts.join('')}</div>`;
}
