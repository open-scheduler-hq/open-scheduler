/**
 * A modal dialog (`<dialog>` opened with `showModal()`): a title, the content, and closing by Escape (the `cancel`
 * the browser sends, or a keydown where the browser sends none) or by the caller. Bryntum's pickers inside the
 * booking form float in the form's own shadow root, so they sit in the dialog's top layer (docs/bryntum.md).
 */
import { type ReactNode, useEffect, useId, useRef } from 'react';

export function Dialog(props: { title: string; onClose(): void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const close = useRef(props.onClose);
  close.current = props.onClose;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    const cancel = (event: Event) => {
      event.preventDefault(); // the caller closes it, so its state says so
      close.current();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      close.current();
    };
    dialog.addEventListener('cancel', cancel);
    dialog.addEventListener('keydown', key);
    return () => {
      dialog.removeEventListener('cancel', cancel);
      dialog.removeEventListener('keydown', key);
      if (dialog.open) dialog.close();
      opener?.focus();
    };
  }, []);

  return (
    <dialog ref={ref} aria-labelledby={titleId} className={props.className ? `dialog ${props.className}` : 'dialog'}>
      <div className="dialog-header">
        <h2 id={titleId}>{props.title}</h2>
      </div>
      <div className="dialog-body">{props.children}</div>
    </dialog>
  );
}
