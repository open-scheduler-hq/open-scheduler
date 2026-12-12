// @vitest-environment happy-dom
/** The `image` field's editor (part E plan decision 20): pick a file, it uploads, shows, and "Remove" clears it. */
import { createRegistry, createTranslator, ProblemError } from '@open-scheduler/core';
import { describe, expect, it, vi } from 'vitest';
import { buildField } from '../src/form/fields';
import { type ImageFiles, imageEditor } from '../src/form/image-editor';

const translator = createTranslator('en');
const context = { locale: 'en', translator, t: translator.t.bind(translator), readOnly: false };

function files(overrides: Partial<ImageFiles> = {}): ImageFiles & { upload: ReturnType<typeof vi.fn> } {
  return {
    url: vi.fn(async (id: string) => `blob:${id}`),
    upload: vi.fn(async () => ({ id: 'new-file' })),
    ...overrides,
  } as ImageFiles & { upload: ReturnType<typeof vi.fn> };
}

function pick(editor: { element: HTMLElement }, file: File): void {
  const input = editor.element.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change'));
}

const PNG = new File([new Uint8Array([0x89, 0x50])], 'scope.png', { type: 'image/png' });

describe('imageEditor', () => {
  it('shows the stored picture', async () => {
    const editor = imageEditor(context, document, files());
    editor.value = 'f1';
    const img = editor.element.querySelector('img') as HTMLImageElement;
    await vi.waitFor(() => expect(img.getAttribute('src')).toBe('blob:f1'));
    expect(img.hidden).toBe(false);
    expect(editor.value).toBe('f1');
  });

  it('uploads a picked file, shows it and tells the form', async () => {
    const given = files();
    const editor = imageEditor(context, document, given);
    const changed = vi.fn();
    editor.onChange(changed);
    pick(editor, PNG);
    await vi.waitFor(() => expect(editor.value).toBe('new-file'));
    expect(given.upload).toHaveBeenCalledWith(PNG);
    expect(changed).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(editor.element.querySelector('img')?.getAttribute('src')).toBe('blob:new-file'));
    const input = editor.element.querySelector('input[type=file]') as HTMLInputElement;
    expect(input.accept).toBe('image/png,image/jpeg,image/webp');
  });

  it('clears on Remove', async () => {
    const editor = imageEditor(context, document, files());
    editor.value = 'f1';
    const changed = vi.fn();
    editor.onChange(changed);
    const remove = [...editor.element.querySelectorAll('button')].find((b) => b.textContent === 'Remove');
    remove?.click();
    expect(editor.value).toBeNull();
    expect(changed).toHaveBeenCalledTimes(1);
    expect((editor.element.querySelector('img') as HTMLImageElement).hidden).toBe(true);
    expect(remove?.hidden).toBe(true);
  });

  it('can’t be cleared while a picture uploads, which would put the picture back (review 351)', async () => {
    let finish: (made: { id: string }) => void = () => {};
    const uploading = new Promise<{ id: string }>((resolve) => {
      finish = resolve;
    });
    const editor = imageEditor(context, document, files({ upload: vi.fn(() => uploading) }));
    editor.value = 'f1';
    const remove = [...editor.element.querySelectorAll('button')].find((b) => b.textContent === 'Remove');
    pick(editor, PNG);
    expect(remove?.disabled).toBe(true);
    finish({ id: 'new-file' });
    await vi.waitFor(() => expect(editor.value).toBe('new-file'));
    await vi.waitFor(() => expect(remove?.disabled).toBe(false));
  });

  it('shows a refusal in words and keeps the value it had', async () => {
    const refusal = new ProblemError({
      status: 422,
      title: 'x',
      code: 'files.not_an_image',
      detail: 'no',
      params: {},
    });
    const editor = imageEditor(context, document, files({ upload: vi.fn(async () => Promise.reject(refusal)) }));
    editor.value = 'f1';
    pick(editor, new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' }));
    const error = editor.element.querySelector('.os-image-error') as HTMLElement;
    await vi.waitFor(() => expect(error.textContent).toBe(translator.t('files.not_an_image')));
    expect(error.hidden).toBe(false);
    expect(editor.value).toBe('f1');
  });

  it('is read-only without files, or in a read-only form', () => {
    const blind = imageEditor(context, document, undefined);
    blind.value = 'f1';
    expect((blind.element.querySelector('input[type=file]') as HTMLInputElement).disabled).toBe(true);
    expect(blind.value).toBe('f1');
    const readOnly = imageEditor({ ...context, readOnly: true }, document, files());
    expect((readOnly.element.querySelector('input[type=file]') as HTMLInputElement).disabled).toBe(true);
  });
});

describe('buildField', () => {
  it('builds the image editor for an image field, with the form files', () => {
    const slot = buildField(
      { key: 'photo', label: 'Photo', type: 'image', required: false, multiple: false, options: null, settings: null },
      {
        registry: createRegistry(),
        serverPlugins: undefined,
        initial: 'f1',
        context,
        document,
        files: files(),
      },
    );
    expect(slot.source).toBe('core');
    expect(slot.read()).toBe('f1');
    expect(slot.editor.element.classList.contains('os-image-field')).toBe(true);
  });
});
