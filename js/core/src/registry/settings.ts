/** Mounting a settings panel (M7 spec §3.2): through the registry's `attempt`, so a broken panel breaks no page. */
import type { Registry, SettingsPanelContext, SettingsPanelContribution } from './index';

/**
 * Mounts `panel` into `element` with `context`, and answers the function that unmounts it: it calls the panel's
 * cleanup once and empties the element; calling it again does nothing. A panel whose `mount` throws is logged once
 * (the registry's `attempt`) and leaves the element empty.
 */
export function mountSettingsPanel(
  registry: Registry,
  panel: SettingsPanelContribution,
  element: HTMLElement,
  context: SettingsPanelContext,
): () => void {
  let mounted = false;
  const cleanup = registry.attempt(panel, () => {
    const answer = panel.mount(element, context);
    mounted = true;
    return answer;
  });
  if (!mounted) element.replaceChildren();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (typeof cleanup === 'function') registry.attempt(panel, cleanup);
    element.replaceChildren();
  };
}
