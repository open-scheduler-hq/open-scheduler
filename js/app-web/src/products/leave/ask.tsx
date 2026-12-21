/** A question before a form of Leave's Settings sends something far-reaching: `await ask(…)`, true for yes. */
import { type ReactNode, useCallback, useState } from 'react';
import { useI18n } from '../../i18n/provider';
import { Dialog } from '../../ui/dialog';

interface Question {
  title: string;
  text: string;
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
      <p>{asked.text}</p>
      <div className="form-actions">
        <button type="button" className="button danger" onClick={() => answer(true)}>
          {asked.confirm}
        </button>
        <button type="button" className="button" onClick={() => answer(false)}>
          {t('app.cancel')}
        </button>
      </div>
    </Dialog>
  );
  return [ask, dialog];
}
