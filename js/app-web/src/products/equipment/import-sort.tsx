/**
 * The import's step "Categories and places" (M10 spec §6.3), for a file whose rows go to several categories or come
 * from Snipe-IT: which statuses come in (those of what is gone or can't be lent start out unticked), where each of the
 * file's categories goes, and where the places the tree lacks are made. The tree and its items are read when the step
 * opens, so it knows which items are there already. Nothing is written here: the next step checks it all.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { type ReactNode, type RefObject, useMemo } from 'react';
import { useI18n } from '../../i18n/provider';
import { StepPart } from '../../people/import-page';
import { Actions } from '../../ui/actions';
import { CheckboxField, FieldGroup, SelectField } from '../../ui/field';
import { Hint } from '../../ui/hint';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import type { EquipmentCategory, EquipmentData } from './data';
import {
  deletedRows,
  type FileValue,
  goesTo,
  groupsOf,
  MAX_VALUES,
  NEW_KINDS,
  placesOf,
  rowsIn,
  rowsKept,
  type Sorted,
  type SortFile,
  sorted,
  suggested,
  valuesOf,
} from './items-sort';
import { isGone } from './snipe-it';
import { type EquipmentTree, useEquipmentTree } from './tree';

/** What the person chose here, beside what the step suggests; kept while they go back and forth. */
export interface SortPicks {
  statuses: ReadonlyMap<string, boolean>;
  deleted: boolean;
  goes: ReadonlyMap<string, string>;
  /** Where the missing places are made: a site's node, '' at the top, null not at all. */
  inside: string | null;
}

export const NO_PICKS: SortPicks = { statuses: new Map(), deleted: false, goes: new Map(), inside: '' };

/** At most this many names are said in one sentence. */
const NAMES_SAID = 20;
/** The names of a sentence: the first of them and how many more there are, when they are too many to read. */
export function namesSaid(t: ReturnType<typeof useI18n>['t'], names: readonly string[]): string {
  if (names.length <= NAMES_SAID) return names.join(', ');
  const first = names.slice(0, NAMES_SAID).join(', ');
  return t('app.equipment.import.andMore', { names: first, count: names.length - NAMES_SAID });
}
/** The list's choices for the missing places, beside a site's `in:<node>`. */
const AT_TOP = 'top';
const NOWHERE = 'none';

/** The import's fields side by side, as many as fit. */
export function FieldGrid(props: { children: ReactNode }) {
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(min(16rem, 100%), 1fr))',
        gap: 2,
        width: '100%',
        maxWidth: '60rem',
      }}
    >
      {props.children}
    </Box>
  );
}

interface SortStepProps {
  workspace: string;
  data: EquipmentData;
  file: SortFile;
  /** The category the import was opened for: where rows without one go. */
  category: EquipmentCategory | undefined;
  picks: SortPicks;
  onPicks(picks: SortPicks): void;
  busy: boolean;
  /** What the check refused before sending anything. */
  problem: string | null;
  onCheck(sorted: Sorted, tree: EquipmentTree): void;
  onBack(): void;
}

export function SortStep(props: SortStepProps & { drawn: RefObject<string | null> }) {
  const { t } = useI18n();
  const tree = useEquipmentTree(props.workspace, props.data);
  return (
    <StepPart step="sort" title={t('app.equipment.import.sortStep')} drawn={props.drawn}>
      <Loaded loading={tree.loading && !tree.data} problem={tree.problem} reload={tree.reload}>
        {tree.data && <Choices {...props} tree={tree.data} />}
      </Loaded>
    </StepPart>
  );
}

function Choices(props: SortStepProps & { tree: EquipmentTree }) {
  const { t } = useI18n();
  const { file, picks, tree, category } = props;
  const categories = props.data.allCategories;
  const has = (key: string) => file.columns.some((column) => column.key === key);
  const statuses = useMemo(() => valuesOf(file, 'status', [...file.rows.keys()]), [file]);
  const deleted = useMemo(() => deletedRows(file), [file]);
  const comesIn = (value: FileValue) => picks.statuses.get(value.key) ?? !isGone(value.name);
  const without = new Set(statuses.filter((value) => !comesIn(value)).map((value) => value.key));
  const rows = rowsIn(file, { without, deleted: picks.deleted });
  const named = has('category');
  const values = named ? valuesOf(file, 'category', rows) : [{ key: '', name: '', count: rows.length }];
  const goes = new Map([...suggested(file, values, rows, tree, categories, category), ...picks.goes]);
  const places = placesOf(file, rowsKept(file, rows, goes), tree);
  const sites = groupsOf(tree).filter((group) => group.path.length === 1);

  const tooMany = [statuses, values].some((found) => found.length > MAX_VALUES);
  const counted = (value: FileValue, none: string) =>
    t('app.equipment.import.withCount', { name: value.name || none, count: value.count });

  if (tooMany) {
    return (
      <>
        <Notice kind="error">{t('app.equipment.import.tooManyValues', { max: MAX_VALUES })}</Notice>
        <Actions>
          <Button onClick={props.onBack}>{t('app.equipment.import.backToColumns')}</Button>
        </Actions>
      </>
    );
  }
  const check = () =>
    props.onCheck(
      sorted(file, { without, deleted: picks.deleted, goes, inside: picks.inside }, tree, categories),
      tree,
    );
  const goal = (value: FileValue, index: number, label: string) => (
    <SelectField
      key={value.key}
      name={`category-${index}`}
      label={label}
      value={goes.get(value.key) ?? ''}
      options={[
        { value: '', label: t(named ? 'app.equipment.import.leaveOut' : 'app.equipment.import.chooseCategory') },
        ...categories.map((each) => ({ value: goesTo(each), label: each.name })),
        // The rows without a category name none that could be made.
        ...(value.key === ''
          ? []
          : NEW_KINDS.map(([kind, preset]) => ({
              value: kind,
              label: t('app.equipment.import.newCategory', { kind: t(`app.equipment.catalogue.kind.${preset}`) }),
            }))),
      ]}
      onChange={(chosen) => props.onPicks({ ...picks, goes: new Map([...picks.goes, [value.key, chosen]]) })}
    />
  );
  return (
    <>
      {(statuses.length > 0 || deleted > 0) && (
        <FieldGroup
          name="statuses"
          legend={t('app.equipment.import.statuses')}
          hint={t('app.equipment.import.statusesHint')}
        >
          {statuses.map((value, index) => (
            <CheckboxField
              key={value.key}
              name={`status-${index}`}
              label={counted(value, t('app.equipment.import.noStatus'))}
              checked={comesIn(value)}
              onChange={(checked) =>
                props.onPicks({ ...picks, statuses: new Map([...picks.statuses, [value.key, checked]]) })
              }
            />
          ))}
          {deleted > 0 && (
            <CheckboxField
              name="deleted"
              label={t('app.equipment.import.deletedToo', { count: deleted })}
              checked={picks.deleted}
              onChange={(checked) => props.onPicks({ ...picks, deleted: checked })}
            />
          )}
        </FieldGroup>
      )}
      {rows.length > 0 && (
        <FieldGroup
          name="categories"
          legend={t('app.equipment.import.categories')}
          hint={t(named ? 'app.equipment.import.categoriesHint' : 'app.equipment.import.categoryHint')}
        >
          <FieldGrid>
            {values.map((value, index) =>
              goal(
                value,
                index,
                named
                  ? counted(value, t('app.equipment.import.noCategory'))
                  : t('app.equipment.import.allGo', { count: value.count }),
              ),
            )}
          </FieldGrid>
        </FieldGroup>
      )}
      {(places.missing.length > 0 || places.several.length > 0) && (
        <FieldGroup name="places" legend={t('app.equipment.import.places')}>
          {places.several.length > 0 && (
            <Hint sx={{ mb: 1.5 }}>
              {t('app.equipment.import.severalPlaces', { names: namesSaid(t, places.several) })}
            </Hint>
          )}
          {places.missing.length > 0 && (
            <>
              <Hint sx={{ mb: 1.5 }}>
                {t('app.equipment.import.missingPlaces', {
                  count: places.missing.length,
                  names: namesSaid(t, places.missing),
                })}
              </Hint>
              <Box sx={{ maxWidth: '29rem' }}>
                <SelectField
                  name="inside"
                  label={t('app.equipment.import.makePlaces')}
                  value={picks.inside === null ? NOWHERE : picks.inside === '' ? AT_TOP : `in:${picks.inside}`}
                  options={[
                    { value: AT_TOP, label: t('app.equipment.import.atTop') },
                    ...sites.map((site) => ({
                      value: `in:${site.id}`,
                      label: t('app.equipment.import.inSite', { site: site.path[0] ?? '' }),
                    })),
                    { value: NOWHERE, label: t('app.equipment.import.notMade') },
                  ]}
                  onChange={(chosen) =>
                    props.onPicks({
                      ...picks,
                      inside: chosen === NOWHERE ? null : chosen === AT_TOP ? '' : chosen.slice(3),
                    })
                  }
                />
              </Box>
            </>
          )}
        </FieldGroup>
      )}
      {props.problem && <Notice kind="error">{props.problem}</Notice>}
      <Actions>
        <Button variant="contained" color="primary" disabled={props.busy} onClick={check}>
          {t('app.equipment.import.check')}
        </Button>
        <Button variant="text" onClick={props.onBack}>
          {t('app.equipment.import.backToColumns')}
        </Button>
      </Actions>
    </>
  );
}
