// @vitest-environment happy-dom
/** `<os-timeline>`'s `filter` and `groupBy` properties (M5 spec §8.2, §9), as far as happy-dom reaches: no Bryntum widget. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// happy-dom has no font set to add Bryntum's icon font to.
vi.mock('../src/assets', async (original) => ({
  ...(await original<typeof import('../src/assets')>()),
  ensureIconFont: () => undefined,
}));

type Timeline = HTMLElement & { filter: unknown; groupBy: unknown; utilization: unknown };

let defined = 0;

/** A tag of its own per test: a page may set properties before the element is defined. */
async function define(): Promise<string> {
  const { OsTimeline } = await import('../src/os-timeline');
  const tag = `os-timeline-props-${++defined}`;
  customElements.define(tag, class extends OsTimeline {});
  return tag;
}

describe('<os-timeline>’s filter and groupBy', () => {
  beforeAll(() => {
    // Bryntum asks for it when it loads.
    window.matchMedia ??= ((media: string) => ({
      matches: false,
      media,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('keeps what a page set before the element was defined, cleaned', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined); // no api-base or workspace here
    const tag = `os-timeline-props-${defined + 1}`;
    const element = document.createElement(tag) as Timeline;
    element.filter = { text: 'Ali', mine: 'yes', fields: { department: ['design'], bad: [1] }, other: 1 };
    element.groupBy = ' department ';
    expect(await define()).toBe(tag);
    document.body.append(element);
    expect(element.filter).toEqual({ text: 'Ali', fields: { department: ['design'] } });
    expect(element.groupBy).toBe('department');
  });

  it('gives a copy, and takes what isn’t a filter or a grouping as none and the tree', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const element = document.createElement(await define()) as Timeline;
    document.body.append(element);
    expect([element.filter, element.groupBy]).toEqual([{}, 'tree']);
    element.filter = { bookingTypes: ['t-1'], mine: true };
    const copy = element.filter as { bookingTypes: string[] };
    copy.bookingTypes.push('t-2');
    expect(element.filter).toEqual({ bookingTypes: ['t-1'], mine: true });
    element.filter = null;
    element.groupBy = 42;
    expect([element.filter, element.groupBy]).toEqual([{}, 'tree']);
    element.groupBy = 'none';
    expect(element.groupBy).toBe('none');
  });

  it('takes utilization as off, percent or left, and true or false as before (M8 part D decision 22)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const element = document.createElement(await define()) as Timeline;
    document.body.append(element);
    expect(element.utilization).toBe('off');
    const seen = [true, 'left', false, ' ON ', 'off', 42].map((value) => {
      element.utilization = value;
      return element.utilization;
    });
    expect(seen).toEqual(['percent', 'left', 'off', 'percent', 'off', 'off']);
  });
});
