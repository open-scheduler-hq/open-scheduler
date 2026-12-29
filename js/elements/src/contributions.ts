/**
 * What `<os-timeline>` shows from the UI registry (M4 spec §10.2): a bar's second line, its name and the words under a
 * resource's (M10 spec §6.3),
 * the tooltip's lines, and the actions of the booking menu and the toolbar. Plugins give text, never markup: everything
 * is encoded here. A contribution that throws, or gives something other than its point takes, is skipped and logged
 * once.
 */
import type {
  ActionContribution,
  BookingContext,
  Contribution,
  Registry,
  ResourceContext,
  TooltipLine,
} from '@open-scheduler/core';

type Encode = (text: string) => string;

/** The bar's second line: the first text a `barText` contribution renders, encoded; '' when none does. */
export function barLine(registry: Registry, active: ReadonlySet<string>, ctx: BookingContext, encode: Encode): string {
  for (const contribution of registry.list('barText', active)) {
    const text = registry.attempt(contribution, () => textOrNothing(contribution, contribution.render(ctx)));
    if (text !== undefined && text.trim() !== '') return `<div class="os-bar-extra">${encode(text)}</div>`;
  }
  return '';
}

/** A booking's name from the first `barName` contribution that renders text, as plain text; '' when none does. */
export function barName(registry: Registry, active: ReadonlySet<string>, ctx: BookingContext): string {
  for (const contribution of registry.list('barName', active)) {
    const text = registry.attempt(contribution, () => textOrNothing(contribution, contribution.render(ctx)));
    if (text !== undefined && text.trim() !== '') return text;
  }
  return '';
}

/** The words under a resource's name from the first `resourceNote` contribution that renders text; '' when none does. */
export function resourceNote(registry: Registry, active: ReadonlySet<string>, ctx: ResourceContext): string {
  for (const contribution of registry.list('resourceNote', active)) {
    const text = registry.attempt(contribution, () => textOrNothing(contribution, contribution.render(ctx)));
    if (text !== undefined && text.trim() !== '') return text;
  }
  return '';
}

function textOrNothing(contribution: Contribution, value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'string') throw new TypeError(`${contribution.id}: a bar text is a string or null`);
  return value;
}

/** The tooltip's lines from every `tooltipLines` contribution: "label value", encoded. */
export function tooltipLines(
  registry: Registry,
  active: ReadonlySet<string>,
  ctx: BookingContext,
  encode: Encode,
): string[] {
  const lines: string[] = [];
  for (const contribution of registry.list('tooltipLines', active)) {
    const pairs = registry.attempt(contribution, () => checkedLines(contribution, contribution.render(ctx)));
    for (const [label, value] of pairs ?? []) {
      lines.push(label === '' ? encode(value) : `<span class="os-tip-label">${encode(label)}</span> ${encode(value)}`);
    }
  }
  return lines;
}

function checkedLines(contribution: Contribution, lines: unknown): readonly TooltipLine[] {
  const isPair = (line: unknown): line is TooltipLine =>
    Array.isArray(line) && line.length === 2 && line.every((part) => typeof part === 'string');
  if (!Array.isArray(lines) || !lines.every(isPair)) {
    throw new TypeError(`${contribution.id}: tooltip lines are a list of [label, value] strings`);
  }
  return lines;
}

/** The actions `visible` offers in `ctx` (all, without it); a `visible` that throws hides its action. */
export function visibleActions<C>(
  registry: Registry,
  actions: readonly ActionContribution<C>[],
  ctx: C,
): ActionContribution<C>[] {
  return actions.filter(
    (action) => registry.attempt(action, () => action.visible === undefined || Boolean(action.visible(ctx))) === true,
  );
}

/** Runs an action. A throw or a rejection is logged once per action, and calls `onError` every time. */
export async function runAction<C>(
  registry: Registry,
  action: ActionContribution<C>,
  ctx: C,
  onError: () => void,
): Promise<void> {
  const started = registry.attempt(action, () => ({ done: action.run(ctx) }));
  if (!started) {
    onError();
    return;
  }
  try {
    await started.done;
  } catch (error) {
    registry.attempt(action, () => {
      throw error; // logged like a throw: once per action
    });
    onError();
  }
}
