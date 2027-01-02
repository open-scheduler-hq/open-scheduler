/**
 * What a plan's bar has for its views (M12 spec §5.1): "View" with its menu, "Filter" with its panel and, where there
 * is room, "Critical path"; and the dialogs that the menu opens.
 */
import ToggleButton from '@mui/material/ToggleButton';
import { type Ref, useState } from 'react';
import { useRoomyLine } from '../../ui/plan-page';
import type { ChosenView } from './chosen-view';
import type { Settings } from './data';
import { FilterButton } from './filter-panel';
import type { Key } from './rows';
import { type SavedView, sendOn, type Views } from './use-views';
import { ColorDialog, ColumnsDialog, SortDialog } from './view-dialogs';
import { type ViewDialog, ViewMenu } from './view-menu';
import { ManageDialog, SaveAsDialog, SaveSharedDialog } from './view-saving';
import type { Words } from './words';

export function ViewTools(props: {
  words: Words;
  views: Views;
  view: ChosenView;
  settings: Settings;
  /** How many tasks the filter finds. */
  found: number;
  /** The columns that are there now. */
  shown: readonly Key[];
  /** Whether the reader may share views and change shared ones. */
  edits: boolean;
  /** Whether the chart shows, which has a critical path. */
  chart: boolean;
  onSaid(sentence: string): void;
  onRefused(name: string, error: unknown): void;
  /** "Filter", for the focus where something else filters the plan. */
  filterButton?: Ref<HTMLButtonElement>;
}) {
  const { words, views, view, settings, edits, shown } = props;
  const { t } = words;
  const { chosen, now } = view;
  const { fields } = settings;
  const roomy = useRoomyLine();
  const [dialog, setDialog] = useState<ViewDialog | null>(null);
  const close = () => setDialog(null);

  const saved = ({ name }: SavedView) => props.onSaid(t('app.gantt.view.saved', { name }));
  /** One's own at once; a shared one after it was said for whom it changes. */
  const save = async () => {
    if (!chosen) return;
    if (chosen.shared) return setDialog('save');
    const body = { settings: view.settings() };
    const { name } = chosen;
    try {
      const answer = await sendOn(
        () => views.change(chosen.id, body),
        (given) => {
          try {
            saved(given());
          } catch (error) {
            props.onRefused(name, error);
          }
        },
      );
      if (answer === 'kept') props.onSaid(t('app.gantt.dialog.later'));
      else saved(answer);
    } catch (error) {
      props.onRefused(name, error);
    }
  };

  const saving = {
    t,
    views,
    onClose: close,
    onSaid: props.onSaid,
    onLate: props.onRefused,
  };
  const part = { t, now, fields, onClose: close, onView: view.change };
  const critical = { on: now.critical, toggle: () => view.change({ critical: !now.critical }) };
  return (
    <>
      <ViewMenu
        t={t}
        views={views}
        chosen={chosen}
        changed={view.changed}
        roomy={roomy}
        critical={props.chart && !roomy ? critical : null}
        onChoose={view.choose}
        onSave={save}
        onDiscard={view.discard}
        onDialog={setDialog}
      />
      <FilterButton
        ref={props.filterButton}
        words={words}
        settings={settings}
        filter={now.filter}
        found={props.found}
        onFilter={(filter) => view.change({ filter })}
      />
      {props.chart && roomy && (
        <ToggleButton
          value="critical"
          selected={critical.on}
          onChange={critical.toggle}
          sx={{ '&:not(.Mui-selected)': { color: 'text.primary' } }}
        >
          {t('app.gantt.chart.critical')}
        </ToggleButton>
      )}
      {dialog === 'saveAs' && (
        <SaveAsDialog
          {...saving}
          settings={view.settings()}
          mayShare={edits}
          onSaved={(made, closed) => {
            saved(made);
            // After the dialog was closed the reader may be with another one by now.
            if (!closed) views.keep((kept) => ({ ...kept, view: made.id, changed: {} }));
          }}
        />
      )}
      {dialog === 'save' && chosen && (
        <SaveSharedDialog {...saving} view={chosen} settings={view.settings()} onSaved={saved} />
      )}
      {dialog === 'manage' && chosen && <ManageDialog {...saving} view={chosen} mayShare={edits} />}
      {dialog === 'columns' && <ColumnsDialog {...part} shown={shown} onColumns={view.name} />}
      {dialog === 'sort' && <SortDialog {...part} />}
      {dialog === 'color' && <ColorDialog {...part} />}
    </>
  );
}
