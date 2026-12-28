/**
 * The dialogs of a plugin's action that the app runs itself, where no timeline or calendar stands (`ViewContext.dialog`):
 * the app's own `Dialog`, which answers as the elements' does (js/elements/src/dialog.ts). Strings are text, never
 * HTML; nodes, which the plugin built, go in as they are, and get the app's look from styles/plugins.css. A button of the
 * dialog answers with its action, Enter in a field with the primary one; what is pressed in the body is the plugin's.
 *
 *     const { dialog, dialogs } = usePluginDialogs();   // `dialog` for the context, `dialogs` drawn on the page
 */
import Button from '@mui/material/Button';
import type { DialogOptions, ViewContext } from '@open-scheduler/core';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Actions } from '../ui/actions';
import { Dialog, DialogBody, DialogFoot } from '../ui/dialog';
import { Form } from '../ui/form';

interface Shown {
  readonly key: number;
  readonly options: DialogOptions;
  answer(id: string | null): void;
}

/** The body's class: the plugin's own controls in it get their look from styles/plugins.css. */
const BODY = 'os-plugin-dialog';

let made = 0;

export function usePluginDialogs(): { dialog: ViewContext['dialog']; dialogs: ReactNode } {
  const [shown, setShown] = useState<readonly Shown[]>([]);
  /** Those not answered yet; null while the page isn't there. */
  const open = useRef<Set<Shown> | null>(null);
  useEffect(() => {
    const waiting = new Set<Shown>();
    open.current = waiting;
    return () => {
      open.current = null;
      for (const each of waiting) each.answer(null);
    };
  }, []);
  const dialog = useCallback(
    (options: DialogOptions) =>
      new Promise<string | null>((resolve) => {
        const waiting = open.current;
        if (!waiting) return resolve(null);
        made += 1;
        const next: Shown = {
          key: made,
          options,
          answer(id) {
            waiting.delete(next);
            setShown((before) => before.filter((each) => each !== next));
            resolve(id);
          },
        };
        waiting.add(next);
        setShown((before) => [...before, next]);
      }),
    [],
  );
  return { dialog, dialogs: shown.map(({ key, ...each }) => <PluginDialog key={key} {...each} />) };
}

function PluginDialog({ options, answer }: Pick<Shown, 'options' | 'answer'>) {
  const primary = options.actions.find((action) => action.primary);
  // As they are given, from the left; the primary one after them, at the right end.
  const others = options.actions
    .filter((action) => action !== primary)
    .reverse()
    .map((action) => (
      <Button key={action.id} onClick={() => answer(action.id)}>
        {action.text}
      </Button>
    ));
  return (
    <Dialog title={options.title} parts onClose={() => answer(null)}>
      <Form
        submit={primary?.text ?? ''}
        onSubmit={async (_, submitter) => {
          if (primary && !submitter?.closest(`.${BODY}`)) answer(primary.id);
        }}
        actions={others}
        frame={(body, buttons) => (
          <>
            <DialogBody foot>{body}</DialogBody>
            <DialogFoot>{primary ? buttons : <Actions>{others}</Actions>}</DialogFoot>
          </>
        )}
      >
        <Body of={options.body} />
      </Form>
    </Dialog>
  );
}

/** What the plugin puts in the dialog; a part of its own, as it is on the page only after the dialog is. */
function Body({ of }: { of: DialogOptions['body'] }) {
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const body = place.current;
    // Filled once: a fragment is empty after that.
    if (!body || body.hasChildNodes()) return;
    for (const part of of === undefined ? [] : [of].flat()) {
      if (typeof part !== 'string') {
        body.append(part);
        continue;
      }
      const text = document.createElement('p');
      text.textContent = part;
      body.append(text);
    }
    // One without a type would send the form: Enter in a field would press it.
    for (const button of body.querySelectorAll('button:not([type])')) button.setAttribute('type', 'button');
  }, [of]);
  return <div ref={place} className={BODY} />;
}
