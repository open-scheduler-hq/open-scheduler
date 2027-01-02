/**
 * What Bryntum makes for a shadow root, beside the widgets in it, and keeps when they are destroyed: it listens to the
 * focus on the root and on the window, has a tooltip for all of the root's widgets, and a layer for what floats over
 * them. Each of these would keep an element that was taken out of the page in memory. The next widget in the same root
 * gets new ones.
 */
import { GlobalEvents, Widget } from '@bryntum/core-community';

/** None of it is in Bryntum's typings: where a version lacks it, a little memory stays behind. */
interface Root {
  bryntum?: { tooltip?: Map<unknown, { destroy: () => void }>; errorTooltip?: { destroy: () => void } } | undefined;
  floatRoot?: HTMLElement | undefined;
}
interface Focus {
  detachFocusListeners?: (root: Root) => void;
}
interface Layers {
  removeFloatRoot?: (layer: HTMLElement) => void;
}

/** To be called once the last widget in `root` is destroyed. */
export function leaveRoot(root: ShadowRoot): void {
  const kept = root as Root;
  const { bryntum: tips, floatRoot } = kept;
  for (const tip of tips?.tooltip?.values() ?? []) tip.destroy();
  tips?.errorTooltip?.destroy();
  kept.bryntum = undefined;
  if (floatRoot) {
    (Widget as unknown as Layers).removeFloatRoot?.(floatRoot);
    floatRoot.remove();
    kept.floatRoot = undefined;
  }
  (GlobalEvents as unknown as Focus).detachFocusListeners?.(kept);
}
