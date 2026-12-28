/**
 * Has `panel`, already in the page, start where `button` does, or as far before it as it takes to end within the
 * toolbar: on a phone, the last button of a row stands near the window's edge. It follows the toolbar's size, as when a
 * phone is turned, until it is taken out of the page.
 */
export function placeUnder(button: HTMLElement, panel: HTMLElement): void {
  const toolbar = button.closest('.os-toolbar');
  const place = () => {
    panel.style.left = '0px'; // measured with all the room there is
    // The panel's place counts from the group its button is in, or, where the row wraps as one, from the toolbar.
    const from = panel.offsetParent?.getBoundingClientRect();
    const row = toolbar?.getBoundingClientRect();
    if (!from || !row) return;
    const last = row.right - from.left - panel.offsetWidth;
    panel.style.left = `${Math.max(row.left - from.left, Math.min(button.offsetLeft, last))}px`;
  };
  place();
  if (!toolbar) return;
  const watch = new ResizeObserver(() => {
    if (panel.isConnected) place();
    else watch.disconnect();
  });
  watch.observe(toolbar);
}
