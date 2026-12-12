/**
 * The `image` field's editor (M8 spec §6.1; part E plan decision 20): the picture, a file input for PNG, JPEG or WebP
 * that uploads as soon as a file is picked, and "Remove". The value is the file's id. A refusal shows its message
 * under the field and keeps the value it had. In a read-only form the picture shows and nothing changes it. Without
 * `files` (a page that can't fetch or upload pictures) there's no picture to show either: the field is disabled. While
 * a picture uploads, "Remove" waits too, or the finished upload would put the picture back.
 */
import { type FieldEditor, type FieldEditorContext, ProblemError } from '@open-scheduler/core';

/** How the editor shows and uploads pictures: an `ImageCache`'s `url` and `uploadImage`, with the page's client. */
export interface ImageFiles {
  url(fileId: string): Promise<string | null>;
  upload(blob: Blob): Promise<{ id: string }>;
}

export const ACCEPTED_PICTURES = 'image/png,image/jpeg,image/webp';

export function imageEditor(
  context: FieldEditorContext,
  document: Document,
  files: ImageFiles | undefined,
): FieldEditor {
  const element = document.createElement('div');
  element.className = 'os-image-field';
  const preview = document.createElement('img');
  preview.alt = '';
  preview.hidden = true;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = ACCEPTED_PICTURES;
  input.disabled = !files || context.readOnly;
  input.setAttribute('aria-label', context.t('ui.form.image_choose'));
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = context.t('ui.form.image_remove');
  remove.hidden = true;
  remove.disabled = !files || context.readOnly;
  const error = document.createElement('span');
  error.className = 'os-image-error';
  error.setAttribute('role', 'alert');
  error.hidden = true;
  element.append(preview, input, remove, error);

  const listeners: (() => void)[] = [];
  let fileId: string | null = null;
  let shown = 0; // the latest picture asked for; an older answer is dropped

  const show = (id: string | null) => {
    const asked = ++shown;
    preview.hidden = true;
    preview.removeAttribute('src');
    remove.hidden = id === null;
    if (id === null || !files) return;
    void files.url(id).then((url) => {
      if (asked !== shown || url === null) return;
      preview.src = url;
      preview.hidden = false;
    });
  };
  const set = (id: string | null) => {
    fileId = id;
    show(id);
  };
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const say = (text: string | null) => {
    error.textContent = text ?? '';
    error.hidden = text === null;
  };

  input.addEventListener('change', () => {
    const picked = input.files?.[0];
    if (!picked || !files) return;
    say(null);
    input.disabled = true;
    remove.disabled = true;
    files
      .upload(picked)
      .then((made) => {
        set(made.id);
        changed();
      })
      .catch((failure: unknown) => {
        say(
          failure instanceof ProblemError
            ? context.t(failure.problem.code, failure.problem.params)
            : context.t('network.error'),
        );
      })
      .finally(() => {
        input.disabled = context.readOnly;
        remove.disabled = context.readOnly;
        input.value = '';
      });
  });
  remove.addEventListener('click', () => {
    say(null);
    set(null);
    changed();
  });

  return {
    element,
    get value() {
      return fileId;
    },
    set value(value: unknown) {
      set(typeof value === 'string' && value !== '' ? value : null);
    },
    focus: () => input.focus(),
    onChange: (listener) => listeners.push(listener),
  };
}
