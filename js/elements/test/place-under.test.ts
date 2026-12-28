// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { placeUnder } from '../src/place-under';

const box = (left: number, width: number) => ({ left, right: left + width, width }) as DOMRect;

describe('a panel under its button', () => {
  let resized: (() => void)[] = [];
  let watched = 0;

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
    resized = [];
    watched = 0;
  });

  /**
   * A panel 220 px wide, or `width`, under a button `at` px into its group of controls. The toolbar starts 100 px into
   * the page; the group, 300 px wide, 8 px into the toolbar. The panel stands in the group, or, where the row wraps as
   * one (`tight`), in the toolbar.
   */
  function open(options: { toolbar: number; at: number; width?: number; tight?: boolean }) {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized.push(callback);
        }
        observe() {
          watched += 1;
        }
        disconnect() {
          watched -= 1;
        }
      },
    );
    const [toolbar, group, panel] = [0, 1, 2].map(() => document.createElement('div')) as [
      HTMLDivElement,
      HTMLDivElement,
      HTMLDivElement,
    ];
    const button = document.createElement('button');
    toolbar.className = 'os-toolbar';
    group.append(button, panel);
    toolbar.append(group);
    document.body.append(toolbar);
    const size = { toolbar: options.toolbar };
    vi.spyOn(toolbar, 'getBoundingClientRect').mockImplementation(() => box(100, size.toolbar));
    vi.spyOn(group, 'getBoundingClientRect').mockReturnValue(box(108, 300));
    vi.spyOn(button, 'offsetLeft', 'get').mockReturnValue(options.at);
    // Where it stood before may leave it less room than it needs.
    vi.spyOn(panel, 'offsetWidth', 'get').mockImplementation(() =>
      panel.style.left === '0px' ? (options.width ?? 220) : 1,
    );
    Object.defineProperty(panel, 'offsetParent', { value: options.tight ? toolbar : group }); // happy-dom has none
    placeUnder(button, panel);
    return { panel, size };
  }

  it('starts where the button does, past the end of the button’s group where the toolbar has room', () => {
    expect(open({ toolbar: 1000, at: 240 }).panel.style.left).toBe('240px');
    expect(open({ toolbar: 360, at: 90, tight: true }).panel.style.left).toBe('90px');
  });

  it('starts before it where it would end outside the toolbar, but within that', () => {
    expect(open({ toolbar: 360, at: 200, tight: true }).panel.style.left).toBe('140px');
    expect(open({ toolbar: 360, at: 200, width: 400, tight: true }).panel.style.left).toBe('0px');
    // In its group, 8 px into the toolbar.
    expect(open({ toolbar: 360, at: 200 }).panel.style.left).toBe('132px');
    expect(open({ toolbar: 360, at: 200, width: 400 }).panel.style.left).toBe('-8px');
  });

  it('follows the toolbar when that gets another width, as a phone does that is turned, until it is closed', () => {
    const { panel, size } = open({ toolbar: 700, at: 400, tight: true });
    expect([panel.style.left, watched]).toEqual(['400px', 1]);
    size.toolbar = 360;
    for (const callback of resized) callback();
    expect(panel.style.left).toBe('140px');
    panel.remove();
    for (const callback of resized) callback();
    expect(watched).toBe(0);
  });
});
