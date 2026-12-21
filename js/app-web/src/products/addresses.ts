/**
 * A product's addresses (M10 spec §2.4): the three built-in products at `/o/<org>/leave|equipment|planning`, any other
 * at `/o/<org>/p/<product>`; a page at `<base>/<page>`, its home page at `<base>` itself.
 */

/** The bases of the built-in products, by product id. */
export const BUILTIN_BASES: Readonly<Record<string, string>> = {
  'products.leave': 'leave',
  'products.equipment': 'equipment',
  'products.planning': 'planning',
};

/** The organization's own pages' first segments, which no product's base may take (B adds People and Locations). */
export const RESERVED_BASES: readonly string[] = ['people', 'locations'];

/** The page a link to a day (`?date=`) in the product's workspace opens, when it isn't the home page. */
export const DATED_PAGES: Readonly<Record<string, string>> = { 'products.leave': 'calendar' };

/** The product whose built-in base is `segment`, or null. */
export function builtinProduct(segment: string): string | null {
  return Object.entries(BUILTIN_BASES).find(([, base]) => base === segment)?.[0] ?? null;
}

/** The product's base: `/o/<org>/leave`, `/o/<org>/p/<product>`. */
export function productBase(organization: string, product: string): string {
  const builtin = BUILTIN_BASES[product];
  const tail = builtin ?? `p/${encodeURIComponent(product)}`;
  return `/o/${encodeURIComponent(organization)}/${tail}`;
}

/** A page's address: the base for the product's `home`, else `<base>/<page>`. */
export function productPagePath(
  organization: string,
  product: { id: string; home: string | null },
  page: string,
): string {
  const base = productBase(organization, product.id);
  return page === product.home ? base : `${base}/${encodeURIComponent(page)}`;
}
