/**
 * The dialog before a status change (M2 spec §5.2): an optional comment for the booking's history, then the action or
 * Back. Every text goes in with `textContent`, so nothing in it is read as HTML.
 */
import type { DialogTexts } from './status';

/** The longest comment the server takes. */
export const MAX_COMMENT = 2000;

let dialogs = 0;

/**
 * Opens the dialog in `host` and answers `{ comment }` on confirm (no `comment` when the box is left empty), or `null`
 * when the user backs out: Back, Escape, or anything else that closes it.
 */
export function askComment(host: ShadowRoot | HTMLElement, texts: DialogTexts): Promise<{ comment?: string } | null> {
  const document = host.ownerDocument ?? globalThis.document;
  const dialog = document.createElement('dialog');
  dialog.className = 'os-comment';
  const title = document.createElement('h2');
  title.id = `os-comment-title-${++dialogs}`;
  title.textContent = texts.title;
  dialog.setAttribute('aria-labelledby', title.id);

  const form = document.createElement('form');
  form.method = 'dialog';
  const note = texts.note === undefined ? undefined : document.createElement('p');
  if (note) {
    note.id = `os-comment-note-${dialogs}`;
    note.className = 'os-comment-note';
    note.textContent = texts.note ?? '';
    dialog.setAttribute('aria-describedby', note.id);
  }
  const label = document.createElement('label');
  label.className = 'os-comment-label';
  const caption = document.createElement('span');
  caption.textContent = texts.comment;
  const area = document.createElement('textarea');
  area.name = 'comment';
  area.rows = 3;
  area.maxLength = MAX_COMMENT;
  label.append(caption, area);

  const buttons = document.createElement('div');
  buttons.className = 'os-comment-buttons';
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'os-comment-back';
  back.textContent = texts.back;
  const confirm = document.createElement('button');
  confirm.type = 'submit';
  confirm.className = 'os-comment-confirm';
  confirm.textContent = texts.confirm;
  buttons.append(back, confirm);
  form.append(title, ...(note ? [note] : []), label, buttons);
  dialog.append(form);

  return new Promise((resolve) => {
    let answer: { comment?: string } | null = null;
    back.addEventListener('click', () => dialog.close());
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const comment = area.value.trim();
      answer = comment === '' ? {} : { comment };
      dialog.close();
    });
    dialog.addEventListener(
      'close',
      () => {
        dialog.remove();
        resolve(answer);
      },
      { once: true },
    );
    host.append(dialog);
    dialog.showModal();
    area.focus();
  });
}
