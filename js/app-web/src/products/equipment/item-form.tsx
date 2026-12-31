/**
 * An item's dialog over the Catalogue (`?item=<id>|new&place=<node>`, M10 spec §6.3): its category (one that isn't
 * archived, or the archived one it is in; a new one can be added from here; a move leaves behind its values of fields
 * the new one lacks and its own rules), name, how many identical pieces, description, its place among the tree's
 * groups, its own "needs a qualification" (shown ticked and fixed while its category needs one for every item, a switch
 * of Settings) and its category's fields. A new item is made and placed in one write (`POST /equipment/items`); a saved
 * one sends only what changed: its details to the core, its mark to the plugin, its place as its node's move. A saved
 * one also has the last day it is offered (§3.15) and can be deleted after one question; one with bookings is kept,
 * which the dialog says, with the focus on that day. Its rules and opening hours are in Settings.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { FieldDef, Problem } from '@open-scheduler/core';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { CustomFields, type CustomFieldsHandle } from '../../admin/custom-fields';
import { useFocusLater } from '../../admin/list';
import { formProblem } from '../../admin/refusal';
import { ApiProblem, problemOf, unwrap } from '../../api/problems';
import type { ApiState } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { ConfirmButton } from '../../ui/confirm-button';
import { DayField } from '../../ui/day-field';
import { Empty } from '../../ui/empty';
import { CheckboxField, Field, SelectField, TextAreaField } from '../../ui/field';
import { firstControl } from '../../ui/focus';
import { useFormState } from '../../ui/form';
import { FormColumns, FormPart } from '../../ui/form-columns';
import { FormDialog, useDialogDone } from '../../ui/form-dialog';
import { Notice } from '../../ui/notice';
import type { CatalogueViewProps } from './catalogue';
import type { EquipmentData } from './data';
import type { EquipmentItem, EquipmentNode, EquipmentTree } from './tree';
import { equipmentHref } from './view';

/** The place select's values beside the groups' ids: the top level, and no place at all. */
const TOP = 'top';
const NONE = 'none';

const WHOLE = /^\d+$/;

const NO_FIELDS: readonly FieldDef[] = [];

/** A category added while the dialog is open: it can be chosen before Equipment's data was read again with it. */
export interface AddedCategory {
  id: string;
  name: string;
}

export interface ItemDialogProps {
  view: CatalogueViewProps;
  tree: ApiState<EquipmentTree>;
  /** `new`, or the item's id. */
  id: string;
  /** The group a new one was asked for in. */
  place: string | null;
  /** The category just added from here, once its dialog has closed. */
  added: AddedCategory | null;
  onAddCategory(): void;
  onClose(): void;
  /** What was done, in words, with the item it was done to; `marked`: its own mark changed, or it is new. */
  onDone(said: string, id: string, marked: boolean): void;
}

function textOf(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim();
}

/**
 * A refusal whose items about one of `defs`' values (`fields.<key>`, as the library refuses them) name the field by
 * its label rather than its key: "“Serial number” is required." Anything else as it is.
 */
function labelled(error: unknown, defs: readonly FieldDef[]): unknown {
  if (!(error instanceof ApiProblem) || !error.problem.errors?.length) return error;
  const labels = new Map(defs.map((def) => [def.key, def.label]));
  const errors = error.problem.errors.map((each) => {
    const path = each.path[0] === 'body' ? each.path.slice(1) : each.path;
    const label = path.length === 2 && path[0] === 'fields' ? labels.get(String(path[1])) : undefined;
    return label === undefined || each.params?.field !== undefined
      ? each
      : { ...each, params: { ...each.params, field: label } };
  });
  return new ApiProblem({ ...error.problem, errors }, error.handled);
}

/** The node's place in words: the names above it and its own, the top one first. */
function pathOf(tree: EquipmentTree, node: EquipmentNode, unnamed: string): string {
  const byId = new Map(tree.nodes.map((each) => [each.id, each]));
  const names: string[] = [];
  let current: EquipmentNode | undefined = node;
  for (let steps = 0; current && steps <= tree.nodes.length; steps += 1) {
    const item = current.resourceId === null ? undefined : tree.items.get(current.resourceId);
    names.unshift(current.resourceId === null ? current.label || unnamed : (item?.name ?? ''));
    current = current.parentId === null ? undefined : byId.get(current.parentId);
  }
  return names.join(' / ');
}

const nodeOf = (tree: EquipmentTree, id: string | null) =>
  id === null ? undefined : tree.nodes.find((node) => node.id === id);

/**
 * Where an item is now: its node's parent (the top), or no place; a new one in the group it was asked to go in, else in
 * the only site there is.
 */
function placeNow(tree: EquipmentTree, item: EquipmentItem | undefined, asked: string | null): string {
  if (item) return item.node === null ? NONE : (nodeOf(tree, item.node)?.parentId ?? TOP);
  if (asked && nodeOf(tree, asked)?.resourceId === null) return asked;
  const sites = tree.nodes.filter((node) => node.parentId === null && node.resourceId === null);
  return sites.length === 1 && sites[0] ? sites[0].id : TOP;
}

/** The categories that take items: an archived one only for an item already in it; the one just added too. */
function categoriesFor(data: EquipmentData, item: EquipmentItem | undefined, added: AddedCategory | null) {
  const choices: AddedCategory[] = data.allCategories.filter((each) => !each.archived || each.id === item?.categoryId);
  return added && !choices.some((each) => each.id === added.id) ? [...choices, added] : choices;
}

export function ItemDialog(props: ItemDialogProps) {
  const { t } = useI18n();
  const { library, products } = useClients();
  const { view, tree, id } = props;
  const { data } = view;
  const isNew = id === 'new';
  const item = isNew ? undefined : tree.data?.items.get(id);
  const values = useRef<CustomFieldsHandle>(null);

  const submit = async (form: FormData) => {
    if (!tree.data) return;
    const name = textOf(form, 'name');
    const count = textOf(form, 'capacity');
    const refused = [
      ...(name ? [] : [{ path: ['name'], code: 'app.equipment.catalogue.nameNeeded' }]),
      ...(WHOLE.test(count) && Number(count) >= 1
        ? []
        : [{ path: ['capacity'], code: 'app.equipment.catalogue.wholeNumber' }]),
    ];
    if (refused.length > 0) throw formProblem(refused);
    const category = data.allCategories.find((each) => each.id === textOf(form, 'category_id'));
    try {
      await write(tree.data, form, name, Number(count));
    } catch (error) {
      throw labelled(error, category?.fieldDefs ?? NO_FIELDS);
    }
  };

  /** Makes the item, or sends what changed of it. */
  const write = async (tree: EquipmentTree, form: FormData, name: string, capacity: number) => {
    const categoryId = textOf(form, 'category_id');
    const description = textOf(form, 'description') || null;
    const current = placeNow(tree, item, props.place);
    const place = textOf(form, 'parent_id') || current;
    // Its category's mark is fixed: its own stays as it is.
    const fixed = data.allCategories.find((each) => each.id === categoryId)?.qualificationRequired ?? false;
    const own = fixed ? null : form.get('qualification_required') === 'on';
    const read = values.current?.read() ?? {};

    if (!item) {
      const made = await unwrap(
        products.POST('/v1/plugins/products/equipment/items', {
          body: {
            category_id: categoryId,
            name,
            capacity,
            description,
            fields: read,
            parent_id: place === TOP || place === NONE ? null : place,
            qualification_required: own ?? false,
          },
        }),
      );
      props.onDone(t('app.equipment.catalogue.added', { name: made.name }), made.id, true);
      return;
    }

    let changed = false;
    let marked = false;
    const changes: Record<string, unknown> = {};
    const moved = categoryId !== item.categoryId;
    const until = textOf(form, 'active_until') || null;
    if (moved) changes.resource_type_id = categoryId;
    if (name !== item.name) changes.name = name;
    if (capacity !== item.capacity) changes.capacity = capacity;
    if (description !== item.description) changes.description = description;
    if (until !== item.activeUntil) changes.active_until = until;
    if (moved || values.current?.changed()) changes.fields = read;
    if (Object.keys(changes).length > 0) {
      await unwrap(
        library.PATCH('/v1/resources/{resource_id}', { params: { path: { resource_id: item.id } }, body: changes }),
      );
      changed = true;
    }
    try {
      if (own !== null && own !== item.required) {
        await unwrap(
          products.PATCH('/v1/plugins/products/equipment/items/{resource_id}', {
            params: { path: { resource_id: item.id } },
            body: { qualification_required: own },
          }),
        );
        changed = true;
        marked = true;
      }
      if (place !== current && place !== NONE) {
        const parent = place === TOP ? null : place;
        if (item.node) {
          const position = tree.nodes.filter((node) => node.parentId === parent && node.id !== item.node).length;
          await unwrap(
            library.PATCH('/v1/nodes/{node_id}', {
              params: { path: { node_id: item.node } },
              body: { parent_id: parent, position },
            }),
          );
        } else {
          await unwrap(
            library.POST('/v1/workspaces/{workspace_id}/nodes', {
              params: { path: { workspace_id: view.workspace } },
              body: { resource_id: item.id, parent_id: parent },
            }),
          );
        }
        changed = true;
      }
    } catch (error) {
      // What went through is stored: the list shows it, and saving again sends the rest.
      if (marked && view.reload) view.reload();
      else if (changed) props.tree.reload();
      throw error;
    }
    props.onDone(t(changed ? 'app.admin.saved' : 'app.admin.unchanged'), item.id, marked);
  };

  const title = isNew
    ? t('app.equipment.admin.newItem')
    : item
      ? t('app.editNamed', { name: item.name })
      : t('app.equipment.admin.item');
  return (
    <FormDialog
      title={title}
      maxWidth="md"
      submit={t(isNew ? 'app.equipment.catalogue.createItem' : 'app.save')}
      disabled={categoriesFor(data, item, props.added).length === 0}
      reading={{ loading: !tree.data, problem: tree.data ? null : tree.problem, reload: tree.reload }}
      gone={tree.data !== undefined && !isNew && !item && t('app.equipment.catalogue.itemGone')}
      onSubmit={submit}
      onClose={props.onClose}
    >
      {tree.data && <ItemFields {...props} tree={tree.data} item={item} values={values} />}
    </FormDialog>
  );
}

function ItemFields(
  props: Omit<ItemDialogProps, 'tree'> & {
    tree: EquipmentTree;
    item: EquipmentItem | undefined;
    values: RefObject<CustomFieldsHandle | null>;
  },
) {
  const { t } = useI18n();
  const { view, tree, item, added } = props;
  const { data } = view;
  const choices = categoriesFor(data, item, added);
  const [categoryId, setCategoryId] = useState(item?.categoryId ?? choices[0]?.id ?? '');
  const [required, setRequired] = useState(item?.required ?? false);
  const { edited } = useFormState();
  const categories = useRef<HTMLDivElement>(null);
  const taken = useRef<string | null>(null);
  // Added from here, it is the one that was missing. Once: the reader may choose another one afterwards.
  useEffect(() => {
    if (!added || taken.current === added.id) return;
    taken.current = added.id;
    setCategoryId(added.id);
    edited();
    if (categories.current) firstControl(categories.current)?.focus();
  }, [added, edited]);
  const category = data.allCategories.find((each) => each.id === categoryId);
  const fixed = category?.qualificationRequired ?? false;
  const unnamed = t('app.equipment.catalogue.unnamedGroup');
  const day = useRef<HTMLDivElement>(null);

  const current = placeNow(tree, item, props.place);
  // Not under itself: an item (a room) may hold groups.
  const below = new Set(item?.node ? [item.node] : []);
  for (const node of tree.nodes) if (node.parentId !== null && below.has(node.parentId)) below.add(node.id);
  const groups = tree.nodes.filter((node) => node.resourceId === null && !below.has(node.id));
  const shown = nodeOf(tree, current);
  const placeOptions = [
    ...(current === NONE ? [{ value: NONE, label: t('app.equipment.catalogue.notPlaced') }] : []),
    { value: TOP, label: t('app.equipment.catalogue.placeTop') },
    ...groups.map((node) => ({ value: node.id, label: pathOf(tree, node, unnamed) })),
    // Only groups take items; a saved item already in another entry (a room, placed in Advanced) shows where it is.
    ...(shown && shown.resourceId !== null ? [{ value: shown.id, label: pathOf(tree, shown, unnamed) }] : []),
  ];

  const addCategory = <Button onClick={props.onAddCategory}>{t('app.equipment.catalogue.addCategory')}</Button>;
  if (choices.length === 0) return <Empty title={t('app.equipment.catalogue.needsCategory')} action={addCategory} />;
  return (
    <>
      <FormColumns>
        <FormPart>
          <Box ref={categories} sx={{ display: 'grid', justifyItems: 'start', gap: 1 }}>
            <SelectField
              name="category_id"
              label={t('app.equipment.catalogue.category')}
              // What a move to another category leaves behind (M10 spec §3.7: an item's own rules are its category's).
              hint={item && categoryId !== item.categoryId ? t('app.equipment.catalogue.categoryLeft') : undefined}
              options={choices.map((each) => ({ value: each.id, label: each.name }))}
              value={categoryId}
              onChange={setCategoryId}
            />
            {!item && addCategory}
          </Box>
          <Field
            name="name"
            label={t('app.equipment.catalogue.name')}
            required
            autoComplete="off"
            defaultValue={item?.name}
          />
          <Field
            name="capacity"
            label={t('app.equipment.catalogue.capacity')}
            hint={t('app.equipment.catalogue.capacityHint')}
            type="number"
            inputMode="numeric"
            min="1"
            step="1"
            required
            defaultValue={item?.capacity ?? 1}
          />
          <TextAreaField
            name="description"
            label={t('app.equipment.catalogue.description')}
            rows={3}
            defaultValue={item?.description ?? ''}
          />
          <SelectField
            name="parent_id"
            label={t('app.equipment.catalogue.place')}
            options={placeOptions}
            defaultValue={current}
          />
          <CheckboxField
            name="qualification_required"
            label={t('app.equipment.catalogue.needsQualification')}
            hint={fixed ? t('app.equipment.catalogue.markFixed') : undefined}
            // Fixed while its category needs one for every item; its own mark again once it doesn't.
            checked={fixed || required}
            onChange={setRequired}
            disabled={fixed}
          />
        </FormPart>
        <FormPart>
          <CustomFields
            defs={category?.fieldDefs ?? NO_FIELDS}
            values={item?.fields ?? {}}
            name="fields"
            handle={props.values}
          />
          {item && (
            <div ref={day}>
              <DayField
                name="active_until"
                label={t('app.equipment.catalogue.lastDay')}
                hint={t('app.equipment.catalogue.lastDayHint')}
                defaultValue={item.activeUntil ?? ''}
              />
            </div>
          )}
        </FormPart>
      </FormColumns>
      {item && <Beside view={view} item={item} day={day} onDone={props.onDone} />}
    </>
  );
}

/** The engine's refusal to delete what has bookings. */
const IN_USE = 'resource.in_use';

/** What else there is to do with an item: its rules in Settings, and deleting it, which one with bookings isn't. */
function Beside(props: {
  view: CatalogueViewProps;
  item: EquipmentItem;
  /** Where the last day it is offered is asked for. */
  day: RefObject<HTMLElement | null>;
  onDone: ItemDialogProps['onDone'];
}) {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const { item, day } = props;
  const later = useFocusLater();
  const done = useDialogDone();
  const [refusal, setRefusal] = useState<Problem | null>(null);

  const remove = async () => {
    setRefusal(null);
    try {
      await unwrap(library.DELETE('/v1/resources/{resource_id}', { params: { path: { resource_id: item.id } } }));
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (found.problem.status !== 404) {
        setRefusal(found.problem);
        if (found.problem.code === IN_USE) later(() => day.current && firstControl(day.current)?.focus());
        return;
      }
    }
    props.onDone(t('app.equipment.catalogue.deleted', { name: item.name }), item.id, false);
    done();
  };

  return (
    <Box sx={{ display: 'grid', gap: 2, pt: 2, borderTop: '1px solid', borderColor: 'divider' }}>
      {refusal && (
        <Notice kind="error" role="alert">
          {refusal.code === IN_USE ? t('app.equipment.catalogue.inUse') : translator.formatProblem(refusal)}
        </Notice>
      )}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 1 }}>
        <Button
          component={Link}
          to={equipmentHref(props.view.organization, 'settings', `?item=${encodeURIComponent(item.id)}`)}
          sx={{ whiteSpace: 'normal' }} // its German words are wider than the narrowest phone
        >
          {t('app.equipment.catalogue.itemRules')}
        </Button>
        <ConfirmButton
          label={t('app.equipment.catalogue.deleteItem')}
          confirm={t('app.equipment.catalogue.deleteItemConfirm')}
          onConfirm={() => void remove()}
        />
      </Box>
    </Box>
  );
}
