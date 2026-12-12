// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askComment, MAX_COMMENT } from '../src/comment';
import type { DialogTexts } from '../src/status';

const TEXTS: DialogTexts = { title: 'Approve this booking?', comment: 'Comment', confirm: 'Approve', back: 'Back' };

describe('askComment', () => {
  let root: ShadowRoot;

  beforeEach(() => {
    const host = document.createElement('div');
    document.body.append(host);
    root = host.attachShadow({ mode: 'open' });
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  function open(texts = TEXTS) {
    const answer = askComment(root, texts);
    const dialog = root.querySelector('dialog');
    if (!dialog) throw new Error('no dialog');
    const area = dialog.querySelector('textarea') as HTMLTextAreaElement;
    const [back, confirm] = [...dialog.querySelectorAll('button')] as HTMLButtonElement[];
    return { answer, dialog, area, back, confirm };
  }

  it('asks with the texts it’s given, as text, and lets at most 2,000 characters in', () => {
    const { dialog, area, back, confirm } = open({ ...TEXTS, title: '<b>Approve</b> this?' });
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector('h2')?.textContent).toBe('<b>Approve</b> this?');
    expect(dialog.querySelector('b')).toBeNull();
    expect(dialog.querySelector('label')?.textContent).toBe('Comment');
    expect([back?.textContent, confirm?.textContent]).toEqual(['Back', 'Approve']);
    expect(area.maxLength).toBe(MAX_COMMENT);
    expect(MAX_COMMENT).toBe(2000);
    expect(dialog.getAttribute('aria-labelledby')).toBe(dialog.querySelector('h2')?.id);
  });

  it('says what else the action does, as a note the dialog is described by, when it’s given one', () => {
    const { dialog } = open({ ...TEXTS, note: 'Your unsaved changes will be discarded.' });
    const note = dialog.querySelector('.os-comment-note');
    expect(note?.textContent).toBe('Your unsaved changes will be discarded.');
    expect(dialog.getAttribute('aria-describedby')).toBe(note?.id);
    dialog.close();
    const plain = open().dialog;
    expect([plain.querySelector('.os-comment-note'), plain.hasAttribute('aria-describedby')]).toEqual([null, false]);
  });

  it('answers the comment on confirm, trimmed, and closes', async () => {
    const { answer, area, confirm } = open();
    area.value = '  Enjoy your trip!  ';
    confirm?.click();
    expect(await answer).toEqual({ comment: 'Enjoy your trip!' });
    expect(root.querySelector('dialog')).toBeNull();
  });

  it('answers no comment when the box is left empty', async () => {
    const { answer, area, confirm } = open();
    area.value = ' \n ';
    confirm?.click();
    expect(await answer).toEqual({});
  });

  it('answers null when the user backs out, with Back or by closing it (Escape)', async () => {
    const first = open();
    first.area.value = 'Never mind';
    first.back?.click();
    expect(await first.answer).toBeNull();
    const second = open();
    second.dialog.close();
    expect(await second.answer).toBeNull();
    expect(root.querySelector('dialog')).toBeNull();
  });
});
