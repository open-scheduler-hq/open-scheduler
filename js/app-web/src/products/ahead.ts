/**
 * The parts of the app (routing/area.ts) that come before somebody presses what needs them: a press then opens at once,
 * also in a tab left open while the server was updated, whose old files are gone.
 *
 * - `Ahead`: on an organization's pages, once the browser has nothing else to do: what a booking or an item is, and the
 *   pages of the products the person sees. Not those of who approves, runs the desk or administers.
 * - `useProductSoon`: the product the address leads to, while the shell's data is still read.
 *
 * One that can't come says nothing here. Who needs it asks for it again, and says so (routing/use-area.ts).
 */
import { useEffect } from 'react';
import { PAGES } from '../pages/pages';
import type { Area } from '../routing/area';
import { EQUIPMENT } from './equipment/pages';
import { GANTT_AREA } from './gantt/pages';
import { LEAVE } from './leave/pages';
import { PLANNING } from './planning/pages';
import { useShell } from './shell-data';

/** Everyone's pages of each product the app ships, by product id. */
export const PRODUCT_PARTS: Readonly<Record<string, Area<object>>> = {
  'products.leave': LEAVE,
  'products.equipment': EQUIPMENT,
  'products.planning': PLANNING,
  'products.gantt': GANTT_AREA,
};

function bring(part: Area<object> | undefined): void {
  if (part?.here() === null) part.bring().catch(() => undefined);
}

/** Runs `run` when the browser has nothing else to do; gives what calls it off. */
function whenIdle(run: () => void): () => void {
  // Safari learnt it late.
  if (typeof window.requestIdleCallback !== 'function') {
    const timer = window.setTimeout(run, 300);
    return () => window.clearTimeout(timer);
  }
  const asked = window.requestIdleCallback(run, { timeout: 5000 });
  return () => window.cancelIdleCallback(asked);
}

export function Ahead(): null {
  const shell = useShell();
  const products = shell?.shown.map((item) => item.product.id).join(' ') ?? '';
  const waits = shell?.loading !== false;
  useEffect(() => {
    if (waits) return;
    return whenIdle(() => {
      bring(PAGES);
      for (const product of products.split(' ')) bring(PRODUCT_PARTS[product]);
    });
  }, [waits, products]);
  return null;
}

export function useProductSoon(product: string | null): void {
  useEffect(() => {
    if (product !== null) bring(PRODUCT_PARTS[product]);
  }, [product]);
}
