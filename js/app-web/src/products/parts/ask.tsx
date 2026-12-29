/** A question before a form of a product's settings sends something far-reaching: `await ask(…)`, true for yes. */
import Button from '@mui/material/Button';
import { type ReactNode, useCallback, useState } from 'react';
import { useI18n } from '../../i18n/provider';
import { Actions } from '../../ui/actions';
import { Dialog } from '../../ui/dialog';

interface Question {
  title: string;
  /** A paragraph, or several. */
  text: string | readonly string[];
  confirm: string;
}

/** The function that asks, and the dialog to put beside the form (never inside it). */
export function useAsk(): [(question: Question) => Promise<boolean>, ReactNode] {
  const { t } = useI18n();
  const [asked, setAsked] = useState<(Question & { answer(yes: boolean): void }) | null>(null);
  const ask = useCallback(
    (question: Question) => new Promise<boolean>((resolve) => setAsked({ ...question, answer: resolve })),
    [],
  );
  const answer = (yes: boolean) => {
    asked?.answer(yes);
    setAsked(null);
  };
  const dialog = asked && (
    <Dialog title={asked.title} onClose={() => answer(false)}>
      {[asked.text].flat().map((paragraph, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two may read alike, and they never move
        <p key={index}>{paragraph}</p>
      ))}
      <Actions>
        <Button variant="contained" color="error" onClick={() => answer(true)}>
          {asked.confirm}
        </Button>
        <Button onClick={() => answer(false)}>{t('app.cancel')}</Button>
      </Actions>
    </Dialog>
  );
  return [ask, dialog];
}
