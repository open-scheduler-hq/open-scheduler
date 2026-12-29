/** What people read of a quota's balance, where it differs from what the API says. */

/**
 * What is used without what still waits for a decision. The API's `used` holds both, for `remaining` counts both off;
 * beside a "Requested" of its own that would read as twice as much. Without what subtracting binary fractions leaves
 * behind: amounts have four decimals.
 */
export function usedWithoutRequested({ used, requested }: { readonly used: number; readonly requested: number }) {
  return Math.round((used - requested) * 10_000) / 10_000 || 0;
}
