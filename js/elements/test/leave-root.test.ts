// @vitest-environment happy-dom
/** What Bryntum leaves in a shadow root goes with the last widget. In a browser, with the real one: gantt.spec.ts. */
import { beforeEach, expect, it, vi } from 'vitest';
import { leaveRoot } from '../src/leave-root';

/** Its functions aren't in Bryntum's typings: another version may not have them. */
const bryntum = vi.hoisted(() => ({
  Widget: {} as { removeFloatRoot?: unknown },
  GlobalEvents: {} as { detachFocusListeners?: unknown },
}));
vi.mock('@bryntum/core-community', () => bryntum);

/** A root as Bryntum leaves it: with a tooltip, and a layer for what floats. */
function left() {
  const root = document.createElement('div').attachShadow({ mode: 'open' });
  const floatRoot = root.appendChild(document.createElement('div'));
  const tip = { destroy: vi.fn() };
  return { floatRoot, tip, root: Object.assign(root, { floatRoot, bryntum: { tooltip: new Map([[1, tip]]) } }) };
}

beforeEach(() => {
  bryntum.Widget = {};
  bryntum.GlobalEvents = {};
});

it('takes the tooltip, the layer and the listeners away', () => {
  const [removeFloatRoot, detachFocusListeners] = [vi.fn(), vi.fn()];
  bryntum.Widget = { removeFloatRoot };
  bryntum.GlobalEvents = { detachFocusListeners };
  const { root, floatRoot, tip } = left();
  leaveRoot(root);
  expect(tip.destroy).toHaveBeenCalledOnce();
  expect(removeFloatRoot).toHaveBeenCalledWith(floatRoot);
  expect(detachFocusListeners).toHaveBeenCalledWith(root);
  expect(root.childNodes).toHaveLength(0);
  expect([root.floatRoot, root.bryntum]).toEqual([undefined, undefined]);
});

it('goes on without the functions that only Bryntum knows, and takes what it can', () => {
  const { root, tip } = left();
  expect(() => leaveRoot(root)).not.toThrow();
  expect(tip.destroy).toHaveBeenCalledOnce();
  expect(root.childNodes).toHaveLength(0);
  expect([root.floatRoot, root.bryntum]).toEqual([undefined, undefined]);
});
