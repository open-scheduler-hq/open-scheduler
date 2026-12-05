import { describe, expect, it } from 'vitest';
import { bryntumLocale } from '../src/locale';

describe('bryntumLocale (M5 spec §15.1)', () => {
  it.each([
    ['de', 'De'],
    ['de-AT', 'De'],
    ['de-CH', 'De'],
    ['en-GB', 'EnGb'],
    ['en-IN', 'EnGb'],
    ['en-AU', 'EnGb'],
    ['en-IE', 'EnGb'],
    ['en', 'En'],
    ['en-US', 'En'],
    ['en-XA', 'En'],
    // Other languages read English texts; their dates keep the region's order (review): day first in French,
    // Brazilian Portuguese or Egyptian Arabic, month first in Japanese and Chinese.
    ['fr', 'EnGb'],
    ['pt-BR', 'EnGb'],
    ['ar-EG', 'EnGb'],
    ['es', 'EnGb'],
    ['ja', 'En'],
    ['zh-CN', 'En'],
  ])('%s → %s', (tag, name) => {
    expect(bryntumLocale(tag)).toBe(name);
  });
});
