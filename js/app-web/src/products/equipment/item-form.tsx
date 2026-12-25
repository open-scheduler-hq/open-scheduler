/**
 * An item's form in the Catalogue (`?item=<id>|new&place=<node>`, M10 spec §6.3): its category (one that isn't
 * archived, or the archived one it is in; without any, the form asks for a category first; a move leaves behind its
 * values of fields the new one lacks and its own rules), name, how many identical pieces, description, its category's
 * fields, its own "needs a qualification" (shown ticked and fixed while its category needs one for every item, a
 * switch of Settings) and its place among the tree's groups. A new item is made and placed in one write
 * (`POST /equipment/items`), then Equipment's data is read again for its mark; a saved one
 * sends only what changed: its details to the core, its mark to the plugin, its place as its node's move. Retiring it
 * sets the last day it is offered (§3.15); deleting it asks once, and one with bookings is kept, which the form says
 * beside the day to retire it. Its rules and opening hours are in Settings.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';
import type { FieldDef, Problem } from '@open-scheduler/core';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { CustomFields, type CustomFieldsHandle } from '../../admin/custom-fields';
import { useFocusLater } from '../../admin/list';
import { formatDay } from '../../admin/numbers';
import { formProblem } from '../../admin/refusal';
import { StatusLine } from '../../admin/status-line';
import { todayIn } from '../../admin/zoned';
import { ApiProblem, problemOf, unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { readAll } from '../../reads/pages';
import { useClients } from '../../session/session';
import { ConfirmButton } from '../../ui/confirm-button';
import { DayField } from '../../ui/day-field';
import { Empty } from '../../ui/empty';
import { CheckboxField, Field, SelectField, TextAreaField } from '../../ui/field';
import { firstControl } from '../../ui/focus';
import { Form } from '../../ui/form';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import type { CatalogueViewProps } from './catalogue';
import { type EquipmentItem, type EquipmentNode, type EquipmentTree, useEquipmentTree } from './tree';
import { catalogueHref, equipmentHref, useSaid, ViewHead } from './view';

/** The place select's values beside the groups' ids: the top level, and no place at all. */
const TOP = 'top';
const NONE = 'none';

const WHOLE = /^\d+$/;

const NO_FIELDS: readonly FieldDef[] = [];

/** Each category's field definitions, by its id. */
type CategoryFields = ReadonlyMap<string, readonly FieldDef[]>;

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

export function ItemForm(props: CatalogueViewProps) {
  const { t } = useI18n();
  const { library } = useClients();
  const [search] = useSearchParams();
  const id = search.get('item') ?? '';
  const isNew = id === 'new';
  const tree = useEquipmentTree(props.workspace, props.data);
  const fields = useApi(
    async (signal): Promise<CategoryFields> => {
      const types = await readAll((cursor) =>
        unwrap(library.GET('/v1/resource-types', { params: { query: { cursor, limit: 200 } }, signal })),
      );
      const categories = new Set(props.data.allCategories.map((category) => category.id));
      return new Map(types.filter((type) => categories.has(type.id)).map((type) => [type.id, type.field_defs]));
    },
    [library, props.data],
  );
  const said = useSaid();
  const [note, setNote] = useState<string | null | undefined>(undefined);
  // The item just made, until the tree is read again with it: its form waits rather than say it doesn't exist.
  const [making, setMaking] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const item = isNew ? undefined : tree.data?.items.get(id);

  useEffect(() => {
    if (said) statusLine.current?.focus();
  }, [said]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a tree read anew ends the wait, with the item or without.
  useEffect(() => setMaking(null), [tree.data]);

  /** `marked`: its own mark changed, which Equipment's data holds, so that is read again (and the tree with it). */
  const saved = (text: string, marked = false) => {
    setNote(text);
    if (marked && props.reload) props.reload();
    else tree.reload();
    later(() => statusLine.current?.focus());
  };
  /** Its mark is in Equipment's data, so that is read again, and the tree with it. */
  const made = (madeId: string) => {
    setNote(undefined); // what the navigation's state says
    setMaking(madeId);
    if (props.reload) props.reload();
    else tree.reload();
  };

  return (
    <>
      <ViewHead
        title={t(isNew ? 'app.equipment.admin.newItem' : 'app.equipment.admin.item')}
        back={t('app.equipment.catalogue.back')}
        to={catalogueHref(props.organization)}
      />
      <StatusLine ref={statusLine}>{note === undefined ? said : note}</StatusLine>
      <Loaded
        // A new item is in the tree once it is read again.
        loading={
          ((tree.loading || making === id) && (!tree.data || (!isNew && !item))) || (fields.loading && !fields.data)
        }
        problem={tree.problem ?? fields.problem}
        reload={() => {
          tree.reload();
          fields.reload();
        }}
      >
        {tree.data &&
          fields.data &&
          (isNew || item ? (
            <ItemEditor
              key={item ? JSON.stringify(item) : 'new'}
              view={props}
              tree={tree.data}
              fields={fields.data}
              item={item}
              place={search.get('place')}
              onSaved={saved}
              onMade={made}
              onNote={setNote}
            />
          ) : (
            <Empty title={t('app.equipment.catalogue.itemGone')} />
          ))}
      </Loaded>
    </>
  );
}

function ItemEditor(props: {
  view: CatalogueViewProps;
  tree: EquipmentTree;
  fields: CategoryFields;
  item: EquipmentItem | undefined;
  place: string | null;
  onSaved(note: string, marked?: boolean): void;
  /** A new item was made, and the address is its form's. */
  onMade(id: string): void;
  onNote(note: string | null): void;
}) {
  const { t } = useI18n();
  const { library, products } = useClients();
  const navigate = useNavigate();
  const { view, tree, item } = props;
  const { data, organization } = view;
  // The categories that take items; an archived one only for an item already in it.
  const choices = data.allCategories.filter((each) => !each.archived || each.id === item?.categoryId);
  const [categoryId, setCategoryId] = useState(item?.categoryId ?? choices[0]?.id ?? '');
  const [required, setRequired] = useState(item?.required ?? false);
  const values = useRef<CustomFieldsHandle>(null);
  const detailsId = useId();
  const category = data.allCategories.find((each) => each.id === categoryId);
  const fixed = category?.qualificationRequired ?? false;
  const defs = props.fields.get(categoryId) ?? NO_FIELDS;
  const unnamed = t('app.equipment.catalogue.unnamedGroup');
  const nodeOf = (id: string | null) => (id === null ? undefined : tree.nodes.find((node) => node.id === id));

  // Where it is now: its node's parent (the top), or no place; a new one in the group it was asked to go in.
  const current = item
    ? item.node === null
      ? NONE
      : (nodeOf(item.node)?.parentId ?? TOP)
    : props.place && nodeOf(props.place)?.resourceId === null
      ? props.place
      : TOP;
  // Not under itself: an item (a room) may hold groups.
  const below = new Set(item?.node ? [item.node] : []);
  for (const node of tree.nodes) if (node.parentId !== null && below.has(node.parentId)) below.add(node.id);
  const groups = tree.nodes.filter((node) => node.resourceId === null && !below.has(node.id));
  const shown = nodeOf(current);
  const placeOptions = [
    ...(current === NONE ? [{ value: NONE, label: t('app.equipment.catalogue.notPlaced') }] : []),
    { value: TOP, label: t('app.equipment.catalogue.placeTop') },
    ...groups.map((node) => ({ value: node.id, label: pathOf(tree, node, unnamed) })),
    // Only groups take items; a saved item already in another entry (a room, placed in Advanced) shows where it is.
    ...(shown && shown.resourceId !== null ? [{ value: shown.id, label: pathOf(tree, shown, unnamed) }] : []),
  ];
  const where = item?.node ? nodeOf(item.node) : undefined;

  if (!item && choices.length === 0) {
    return (
      <Empty
        title={t('app.equipment.catalogue.needsCategory')}
        action={
          <Button
            component={Link}
            to={catalogueHref(organization, '?category=new')}
            variant="contained"
            color="primary"
          >
            {t('app.equipment.catalogue.addCategory')}
          </Button>
        }
      />
    );
  }

  const submit = async (form: FormData) => {
    const name = textOf(form, 'name');
    const count = textOf(form, 'capacity');
    const refused = [
      ...(name ? [] : [{ path: ['name'], code: 'app.equipment.catalogue.nameNeeded' }]),
      ...(WHOLE.test(count) && Number(count) >= 1
        ? []
        : [{ path: ['capacity'], code: 'app.equipment.catalogue.wholeNumber' }]),
    ];
    if (refused.length > 0) throw formProblem(refused);
    try {
      await write(form, name, Number(count));
    } catch (error) {
      throw labelled(error, defs);
    }
  };

  /** Makes the item, or sends what changed of it. */
  const write = async (form: FormData, name: string, capacity: number) => {
    const description = textOf(form, 'description') || null;
    const place = textOf(form, 'parent_id') || current;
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
      navigate(catalogueHref(organization, `?item=${encodeURIComponent(made.id)}`), {
        replace: true,
        state: { said: t('app.equipment.catalogue.added', { name: made.name }) },
      });
      props.onMade(made.id);
      return;
    }

    let changed = false;
    let marked = false;
    const changes: Record<string, unknown> = {};
    const moved = categoryId !== item.categoryId;
    if (moved) changes.resource_type_id = categoryId;
    if (name !== item.name) changes.name = name;
    if (capacity !== item.capacity) changes.capacity = capacity;
    if (description !== item.description) changes.description = description;
    if (moved || values.current?.changed()) changes.fields = read;
    if (Object.keys(changes).length > 0) {
      await unwrap(
        library.PATCH('/v1/resources/{resource_id}', { params: { path: { resource_id: item.id } }, body: changes }),
      );
      changed = true;
    }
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
    if (!changed) {
      props.onNote(t('app.admin.unchanged'));
      return;
    }
    props.onSaved(t('app.admin.saved'), marked);
  };

  return (
    <Box
      sx={{
        display: 'grid',
        // What there is to do with the item stands beside its form where both fit, else under it.
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: '28rem minmax(0, 26rem)' },
        gap: { xs: 4, lg: 6 },
        alignItems: 'start',
      }}
    >
      <Form
        label={t('app.equipment.catalogue.itemForm')}
        onSubmit={submit}
        submit={t(item ? 'app.save' : 'app.equipment.catalogue.createItem')}
      >
        {where && <Typography sx={{ color: 'text.secondary' }}>{pathOf(tree, where, unnamed)}</Typography>}
        <SelectField
          name="category_id"
          label={t('app.equipment.catalogue.category')}
          // What a move to another category leaves behind (M10 spec §3.7: an item's own rules are its category's).
          hint={item && categoryId !== item.categoryId ? t('app.equipment.catalogue.categoryLeft') : undefined}
          options={choices.map((each) => ({ value: each.id, label: each.name }))}
          value={categoryId}
          onChange={setCategoryId}
        />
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
        <CheckboxField
          name="qualification_required"
          label={t('app.equipment.catalogue.needsQualification')}
          hint={fixed ? t('app.equipment.catalogue.markFixed') : undefined}
          // Fixed while its category needs one for every item; its own mark again once it doesn't.
          checked={fixed || required}
          onChange={setRequired}
          disabled={fixed}
        />
        <SelectField
          name="parent_id"
          label={t('app.equipment.catalogue.place')}
          options={placeOptions}
          defaultValue={current}
        />
        <Box {...(defs.length > 0 ? { role: 'group', 'aria-labelledby': detailsId } : {})}>
          {defs.length > 0 && (
            <Typography variant="h3" id={detailsId} sx={{ mt: 1, mb: 1.5 }}>
              {t('app.equipment.catalogue.details')}
            </Typography>
          )}
          <CustomFields defs={defs} values={item?.fields ?? {}} name="fields" handle={values} />
        </Box>
      </Form>
      {item && (
        <Box sx={{ display: 'grid', justifyItems: 'start', gap: 2 }}>
          <Button
            component={Link}
            to={equipmentHref(organization, 'settings', `?item=${encodeURIComponent(item.id)}`)}
            sx={{ whiteSpace: 'normal' }} // its German words are wider than the narrowest phone
          >
            {t('app.equipment.catalogue.itemRules')}
          </Button>
          <RetireOrDelete view={view} item={item} onSaved={props.onSaved} />
        </Box>
      )}
    </Box>
  );
}

/** "No longer offered after …", "Offer it again", and deleting it, which one with bookings turns into retiring it. */
function RetireOrDelete(props: { view: CatalogueViewProps; item: EquipmentItem; onSaved(note: string): void }) {
  const { t, tag, translator } = useI18n();
  const { library } = useClients();
  const navigate = useNavigate();
  const { item, view } = props;
  const id = useId();
  const day = useRef<HTMLDivElement>(null);
  const later = useFocusLater();
  const [inUse, setInUse] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);

  const lastDay = (activeUntil: string | null) =>
    unwrap(
      library.PATCH('/v1/resources/{resource_id}', {
        params: { path: { resource_id: item.id } },
        body: { active_until: activeUntil },
      }),
    );

  const retire = async (form: FormData) => {
    const chosen = String(form.get('active_until') ?? '').trim();
    if (!chosen) throw formProblem([{ path: ['active_until'], code: 'app.equipment.catalogue.pickDay' }]);
    setRefusal(null);
    await lastDay(chosen);
    props.onSaved(t('app.admin.saved'));
  };

  const offerAgain = async () => {
    setRefusal(null);
    try {
      await lastDay(null);
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
      return;
    }
    props.onSaved(t('app.admin.saved'));
  };

  const remove = async () => {
    setRefusal(null);
    setInUse(false);
    try {
      await unwrap(library.DELETE('/v1/resources/{resource_id}', { params: { path: { resource_id: item.id } } }));
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (found.problem.code === 'resource.in_use') {
        setInUse(true);
        later(() => day.current && firstControl(day.current)?.focus());
        return;
      }
      if (found.problem.status !== 404) {
        setRefusal(found.problem);
        return;
      }
    }
    navigate(catalogueHref(view.organization), {
      replace: true,
      state: { said: t('app.equipment.catalogue.deleted', { name: item.name }) },
    });
  };

  return (
    <Card
      component="section"
      aria-labelledby={id}
      sx={{ display: 'grid', justifyItems: 'start', gap: 2, width: '100%', p: 2.5, '& > form': { width: '100%' } }}
    >
      <Typography variant="h3" id={id}>
        {t('app.equipment.catalogue.retireOrDelete')}
      </Typography>
      {inUse && (
        <Notice kind="error" role="alert">
          {t('app.equipment.catalogue.inUse')}
        </Notice>
      )}
      {refusal && (
        <Notice kind="error" role="alert">
          {translator.formatProblem(refusal)}
        </Notice>
      )}
      {item.activeUntil && (
        <Typography>{t('app.equipment.catalogue.retired', { date: formatDay(item.activeUntil, tag) })}</Typography>
      )}
      <Form
        label={t('app.equipment.catalogue.retireForm')}
        onSubmit={retire}
        submit={t('app.equipment.catalogue.retire')}
        quiet
        actions={
          item.activeUntil && (
            <Button onClick={() => void offerAgain()}>{t('app.equipment.catalogue.offerAgain')}</Button>
          )
        }
      >
        <div ref={day}>
          <DayField
            name="active_until"
            label={t('app.equipment.catalogue.lastDay')}
            defaultValue={item.activeUntil ?? todayIn(view.data.zone)}
          />
        </div>
      </Form>
      <ConfirmButton
        label={t('app.equipment.catalogue.deleteItem')}
        confirm={t('app.equipment.catalogue.deleteItemConfirm')}
        onConfirm={() => void remove()}
      />
    </Card>
  );
}
