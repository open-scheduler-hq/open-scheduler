/**
 * Bryntum's time field draws its hours and minutes in a `<bry-time>` element whose shadow root holds a fixed `<style>`
 * (Core/widget/TimeField.js). The app's `style-src 'self'` would block it, so the app's policy allows that one text by
 * its hash, no other inline style (found by the part E e2e: the new-booking dialog for a type with times). A Bryntum
 * upgrade that changes the text fails here: put the new hash in the app's policy.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

function read(path: string): string {
  return readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
}

describe("the app's content security policy", () => {
  it("allows the time field's shadow style by its hash", () => {
    const source = read('../../elements/node_modules/@bryntum/core-community/lib/Core/widget/TimeField.js');
    const style = /\bstyles = `([^`]*)`/.exec(source)?.[1];
    expect(style).toContain(':host');
    const hash = createHash('sha256')
      .update(style ?? '')
      .digest('base64');
    const policy = read('../../../python/open-scheduler-app/src/open_scheduler_app/web/headers.py');
    expect(policy).toContain(`_TIME_FIELD_STYLE: Final = "'sha256-${hash}'"`);
    // It may insert the element empty and fill it after (in German it does): the empty text's hash, which applies
    // nothing, is allowed too.
    const empty = createHash('sha256').update('').digest('base64');
    expect(policy).toContain(`_EMPTY_STYLE: Final = "'sha256-${empty}'"`);
  });
});
