/**
 * The dialogs that save a plan's view, rename it and delete it (M12 spec §5.1). Without a connection what is sent is
 * kept, as a task's dialog does it: until the answer the dialog is only to read, and a refusal that comes late stands
 * in it with everything that was typed. Closed meanwhile, the page says it.
 */
import { useEffect, useRef, useState } from 'react';
import { formProblem } from '../../admin/refusal';
import { ConfirmButton } from '../../ui/confirm-button';
import { CheckboxField, Field } from '../../ui/field';
import { FormDialog, useDialogDone } from '../../ui/form-dialog';
import { Hint } from '../../ui/hint';
import { type Late, TakeLate } from './late';
import type { ViewSettings } from './rows';
import { Kept, WRAPS } from './task-dialog';
import { type SavedView, sendOn, type Views } from './use-views';
import type { T } from './words';

/** What is wrong with the name stands at the name. */
const AT_NAME = { 'products.gantt_view_name_taken': 'name' } as const;

interface SavingProps {
  t: T;
  views: Views;
  onClose(): void;
  /** What the page says of it. */
  onSaid(sentence: string): void;
  /** It was refused after the dialog had been closed. */
  onLate(name: string, error: unknown): void;
}

/** Sends for a form: gives what its `onSubmit` is to give, and keeps what has no answer yet. */
function useSaving(props: Pick<SavingProps, 'onLate'>) {
  const [kept, setKept] = useState(false);
  const [late, setLate] = useState<Late | null>(null);
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  /** `done` with the answer: what it throws is the form's. `closed`: the dialog was by then. */
  const send = async <Of,>(
    name: string,
    request: (again: boolean) => Promise<Of>,
    done: (answer: Of, closed: boolean) => void,
  ) => {
    const answer = await sendOn(request, (given) => {
      if (open.current) {
        setKept(false);
        setLate(() => () => done(given(), false));
        return;
      }
      try {
        done(given(), true);
      } catch (error) {
        props.onLate(name, error);
      }
    });
    if (answer === 'kept') {
      setKept(true);
      return 'stay';
    }
    return done(answer, false);
  };
  /** The answer that came late, if there is one. */
  const taken = (): { given: unknown } | null => {
    if (!late) return null;
    setLate(null);
    return { given: late() };
  };
  return { kept, late, send, taken };
}

const nameIn = (form: FormData): string => {
  const name = String(form.get('name') ?? '').trim();
  if (!name) throw formProblem([{ path: ['name'], code: 'app.gantt.plan.form.nameNeeded' }]);
  return name;
};

function ShareField(props: { t: T; disabled: boolean }) {
  const { t, disabled } = props;
  return (
    <CheckboxField
      name="shared"
      label={t('app.gantt.view.share')}
      hint={t('app.gantt.view.share.hint')}
      disabled={disabled}
    />
  );
}

/** A new view of what shows now. */
export function SaveAsDialog(
  props: SavingProps & {
    settings: ViewSettings;
    mayShare: boolean;
    onSaved(view: SavedView, closed: boolean): void;
  },
) {
  const { t, views, settings } = props;
  const { kept, late, send, taken } = useSaving(props);
  return (
    <FormDialog
      title={t('app.gantt.view.saveAs.title')}
      onClose={props.onClose}
      submit={kept ? null : t('app.save')}
      codeFields={AT_NAME}
      onSubmit={async (form) => {
        const before = taken();
        if (before) return before.given;
        const body = { name: nameIn(form), shared: form.get('shared') !== null, settings };
        return send(body.name, (again) => views.add(body, again), props.onSaved);
      }}
    >
      {kept && <Kept />}
      <TakeLate late={late} />
      <Field
        name="name"
        label={t('app.gantt.plans.name')}
        required
        autoComplete="off"
        maxLength={120}
        disabled={kept}
      />
      {props.mayShare && <ShareField t={t} disabled={kept} />}
      <Hint>{t('app.gantt.view.saveAs.about')}</Hint>
    </FormDialog>
  );
}

/** Before a shared view changes: for whom it does. */
export function SaveSharedDialog(
  props: SavingProps & { view: SavedView; settings: ViewSettings; onSaved(view: SavedView): void },
) {
  const { t, views, view, settings } = props;
  const { kept, late, send, taken } = useSaving(props);
  return (
    <FormDialog
      title={t('app.gantt.view.save', { name: view.name })}
      onClose={props.onClose}
      submit={kept ? null : t('app.save')}
      onSubmit={async () => {
        const before = taken();
        if (before) return before.given;
        return send(view.name, () => views.change(view.id, { settings }), props.onSaved);
      }}
    >
      {kept && <Kept />}
      <TakeLate late={late} />
      <p>{t('app.gantt.view.save.shared')}</p>
    </FormDialog>
  );
}

export function ManageDialog(props: SavingProps & { view: SavedView; mayShare: boolean }) {
  const { t, views, onSaid } = props;
  // As it was when the dialog opened: what others make of it meanwhile doesn't change what is typed.
  const [view] = useState(props.view);
  const { kept, late, send, taken } = useSaving(props);
  const saved = (now: SavedView) => onSaid(t('app.gantt.view.saved', { name: now.name }));
  return (
    <FormDialog
      title={t('app.gantt.view.manage.title', { name: view.name })}
      onClose={props.onClose}
      submit={kept ? null : t('app.save')}
      codeFields={AT_NAME}
      onSubmit={async (form) => {
        const before = taken();
        if (before) return before.given;
        const name = nameIn(form);
        const body = { ...(name !== view.name && { name }), ...(form.get('shared') !== null && { shared: true }) };
        if (Object.keys(body).length === 0) return undefined;
        return send(name, () => views.change(view.id, body), saved);
      }}
      {...(!kept && {
        more: (
          <DeleteView
            t={t}
            view={view}
            onDelete={async (close) => {
              const gone = () => {
                onSaid(t('app.gantt.view.deleted', { name: view.name }));
                close();
              };
              try {
                await send(view.name, () => views.remove(view.id), gone);
              } catch (error) {
                props.onLate(view.name, error);
                close();
              }
            }}
          />
        ),
      })}
    >
      {kept && <Kept />}
      <TakeLate late={late} />
      {view.shared && <Hint sx={WRAPS}>{t('app.gantt.view.manage.shared')}</Hint>}
      <Field
        name="name"
        label={t('app.gantt.plans.name')}
        required
        autoComplete="off"
        maxLength={120}
        defaultValue={view.name}
        disabled={kept}
      />
      {view.mine && props.mayShare && <ShareField t={t} disabled={kept} />}
    </FormDialog>
  );
}

function DeleteView(props: { t: T; view: SavedView; onDelete(close: () => void): void }) {
  const { t, view } = props;
  const done = useDialogDone();
  return (
    <ConfirmButton
      label={t('app.gantt.view.delete')}
      question={t(view.shared ? 'app.gantt.view.delete.questionShared' : 'app.gantt.view.delete.question', {
        name: view.name,
      })}
      confirm={t('app.gantt.view.delete')}
      onConfirm={() => props.onDelete(done)}
    />
  );
}
