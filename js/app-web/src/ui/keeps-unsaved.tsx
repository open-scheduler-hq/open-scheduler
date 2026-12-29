/**
 * Stands around the forms of a page: a link that leads away from them asks first while something entered in one of them
 * isn't saved ("Discard your changes?"), as one in a dialog does (leaving.tsx). Each `Form` in it says whether it holds
 * something, and the link takes `followed` (unsaved.ts).
 */
import Button from '@mui/material/Button';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n/provider';
import { Actions } from './actions';
import { Dialog } from './dialog';
import { opensApart } from './leaving';
import { type Unsaved, UnsavedContext } from './unsaved';

export function KeepsUnsaved(props: { children: ReactNode }) {
  const { t } = useI18n();
  const forms = useRef(new Set<object>());
  /** The link that was pressed, while it asks. */
  const [link, setLink] = useState<HTMLAnchorElement | null>(null);
  const unsaved = useMemo<Unsaved>(
    () => ({
      holds: (form, something) => {
        if (something) forms.current.add(form);
        else forms.current.delete(form);
      },
      followed: (event) => {
        if (forms.current.size === 0 || opensApart(event, event.currentTarget)) return;
        event.preventDefault();
        setLink(event.currentTarget);
      },
    }),
    [],
  );
  const stay = () => setLink(null);
  return (
    <UnsavedContext.Provider value={unsaved}>
      {props.children}
      {link && (
        <Dialog title={t('app.discard.question')} onClose={stay}>
          <p>{t('app.discard.page')}</p>
          <Actions>
            <Button
              variant="contained"
              color="error"
              onClick={() => {
                forms.current.clear();
                stay();
                link.click();
              }}
            >
              {t('app.discard.yes')}
            </Button>
            <Button onClick={stay}>{t('app.discard.no')}</Button>
          </Actions>
        </Dialog>
      )}
    </UnsavedContext.Provider>
  );
}
