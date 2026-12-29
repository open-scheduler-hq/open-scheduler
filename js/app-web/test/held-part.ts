/** A part of the app that comes when it is needed (src/routing/area.ts), as if it weren't here yet: the test lets it come. */
import { act } from '@testing-library/react';
import { vi } from 'vitest';
import type { Area } from '../src/routing/area';

export function heldPart<Part>(area: Area<Part>) {
  const { bring } = area;
  let here: Part | null = null;
  let asked = 0;
  let waiting: { resolve(part: Part): void; reject(reason: unknown): void }[] = [];
  let coming: Promise<Part> | null = null;
  vi.spyOn(area, 'here').mockImplementation(() => here);
  vi.spyOn(area, 'bring').mockImplementation(() => {
    if (coming) return coming;
    asked += 1;
    coming = new Promise<Part>((resolve, reject) => {
      waiting.push({ resolve, reject });
    }).finally(() => {
      coming = null;
    });
    return coming;
  });
  const settle = (all: (one: (typeof waiting)[number]) => void) =>
    act(async () => {
      const now = waiting;
      waiting = [];
      for (const one of now) all(one);
    });
  return {
    /** How often its script was asked for. */
    asked: () => asked,
    async arrives() {
      const part = await bring();
      here = part;
      await settle((one) => one.resolve(part));
    },
    fails: () => settle((one) => one.reject(new TypeError('Failed to fetch dynamically imported module'))),
  };
}
