/**
 * Remembers which control of `panel` has the focus, and where in a text, for when the panel's controls are made anew:
 * what this returns gives the focus to the one that took its place.
 */
export function holdFocus(panel: HTMLElement): () => void {
  const active = (panel.getRootNode() as Document | ShadowRoot).activeElement;
  if (!panel.contains(active)) return () => {};
  const { name, value, type, selectionStart, selectionEnd } = active as HTMLInputElement;
  return () => {
    const controls = [...panel.querySelectorAll<HTMLInputElement>('input, button')];
    const again = controls.find((control) => control.name === name && (type !== 'checkbox' || control.value === value));
    again?.focus();
    if (type === 'search') again?.setSelectionRange(selectionStart, selectionEnd);
  };
}
