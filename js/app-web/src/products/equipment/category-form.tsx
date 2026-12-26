/**
 * A category's dialogs over the Catalogue (`?category=<id>|new`, M10 spec §6.3). A new one has a name and a kind, the
 * preset that gives it its first fields and rules, in the page's language; another category's name is said at the
 * field. An item's dialog opens the same one over itself, for an item that needs another category. A saved one has its
 * name (renamed with its booking type and own hours, one write of the plugin's) and its fields, saved as its type's
 * definitions only: a change that could show a private field's values to more people is the organization's
 * administrators' alone, and the picture and Responsible keep their keys and types: their rows offer no Remove and say
 * why (the server refuses such a change too). Its rules and hours are in Settings. An id that isn't one of Equipment's
 * categories (another type's) is said to be none.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { useRef } from 'react';
import { Link } from 'react-router';
import { FieldDefsEditor, fieldDefsOf, sameFieldDefs, useFieldTypes } from '../../admin/field-defs';
import { formProblem } from '../../admin/refusal';
import { problemOf, unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Field, SelectField } from '../../ui/field';
import { FormDialog } from '../../ui/form-dialog';
import type { CatalogueViewProps } from './catalogue';
import type { Preset } from './data';
import type { AddedCategory } from './item-form';
import { equipmentHref } from './view';

const PRESETS: readonly Preset[] = ['instrument', 'loan', 'room'];

/** Another category's name, said at the name's field. */
const NAME_TAKEN = { 'products.category_name_taken': 'name' } as const;

/**
 * The fields every category keeps, with their types, as the plugin's guard keeps them (`products.field_kept`): the
 * picture and Responsible, which the pages read.
 */
const KEPT_FIELDS: Readonly<Record<string, string>> = { image: 'image', responsible: 'principals' };

function nameOf(form: FormData): string {
  const name = String(form.get('name') ?? '').trim();
  if (!name) throw formProblem([{ path: ['name'], code: 'app.equipment.catalogue.nameNeeded' }]);
  return name;
}

export function NewCategoryDialog(props: { onMade(category: AddedCategory): void; onClose(): void }) {
  const { t, language } = useI18n();
  const { products } = useClients();
  return (
    <FormDialog
      title={t('app.equipment.admin.newCategory')}
      submit={t('app.equipment.catalogue.createCategory')}
      codeFields={NAME_TAKEN}
      onSubmit={async (form) => {
        const name = nameOf(form);
        const preset = String(form.get('preset') ?? 'loan') as Preset;
        const made = await unwrap(
          products.POST('/v1/plugins/products/equipment/categories', { body: { name, preset, language } }),
        );
        props.onMade({ id: made.resource_type_id, name: made.name });
      }}
      onClose={props.onClose}
    >
      <Field name="name" label={t('app.equipment.catalogue.name')} required autoComplete="off" />
      <SelectField
        name="preset"
        label={t('app.equipment.catalogue.kind')}
        hint={t('app.equipment.catalogue.kindHint')}
        options={PRESETS.map((preset) => ({ value: preset, label: t(`app.equipment.catalogue.kind.${preset}`) }))}
        defaultValue="loan"
      />
    </FormDialog>
  );
}

export function CategoryDialog(props: {
  view: CatalogueViewProps;
  id: string;
  onClose(): void;
  /** What was done, in words; `changed`: Equipment's data is another now. */
  onDone(said: string, changed: boolean): void;
}) {
  const { t } = useI18n();
  const { library, products } = useClients();
  const { view, id } = props;
  const read = useApi(
    (signal) =>
      unwrap(
        library.GET('/v1/resource-types/{resource_type_id}', { params: { path: { resource_type_id: id } }, signal }),
      ),
    [library, id],
  );
  const fieldTypes = useFieldTypes({ principalsAllowed: true });
  const category = view.data.allCategories.find((each) => each.id === id);
  const stored = read.data;
  /** The name the server has: a rename stays when the fields are refused after it. */
  const kept = useRef<string | null>(null);

  const save = async (form: FormData) => {
    if (!stored || !category) return;
    const name = nameOf(form);
    const defs = fieldDefsOf(form, 'field_defs', stored.field_defs);
    const renamed = name !== (kept.current ?? category.name);
    const redefined = !sameFieldDefs(defs, stored.field_defs);
    if (renamed) {
      const answer = await unwrap(
        products.PATCH('/v1/plugins/products/equipment/categories/{resource_type_id}', {
          params: { path: { resource_type_id: id } },
          body: { name },
        }),
      );
      kept.current = answer.name;
    }
    if (redefined) {
      try {
        await unwrap(
          library.PATCH('/v1/resource-types/{resource_type_id}', {
            params: { path: { resource_type_id: id } },
            body: { field_defs: defs },
          }),
        );
      } catch (error) {
        if (renamed) view.reload?.();
        // A change that could show a private field's values to more people is `tenant.admin`'s (M10 spec §3.2): an
        // equipment admin may change the rest, so any refusal here is one the organization's administrators can make.
        if (problemOf(error).problem.status === 403) {
          throw formProblem([{ path: ['field_defs'], code: 'app.equipment.catalogue.fieldsAdminOnly' }]);
        }
        throw error;
      }
    }
    const changed = renamed || redefined || kept.current !== null;
    props.onDone(t(changed ? 'app.admin.saved' : 'app.admin.unchanged'), changed);
  };

  // Another type (Person) isn't a category.
  const gone = read.problem?.status === 404 || (stored !== undefined && !category);
  return (
    <FormDialog
      title={category ? t('app.editNamed', { name: category.name }) : t('app.equipment.admin.category')}
      maxWidth="md"
      submit={t('app.save')}
      codeFields={{ ...NAME_TAKEN, 'products.field_kept': 'field_defs' }}
      reading={{ loading: read.loading && !stored, problem: read.problem, reload: read.reload }}
      gone={gone && t('app.equipment.catalogue.categoryGone')}
      onSubmit={save}
      onClose={props.onClose}
    >
      {category && stored && (
        <>
          <Field
            name="name"
            label={t('app.equipment.catalogue.name')}
            required
            autoComplete="off"
            defaultValue={category.name}
          />
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 20px' }}>
            <Typography sx={{ color: 'text.secondary' }}>
              {t('app.equipment.catalogue.kindIs', { kind: t(`app.equipment.catalogue.kind.${category.preset}`) })}
            </Typography>
            <Button
              component={Link}
              to={equipmentHref(view.organization, 'settings', `?category=${encodeURIComponent(id)}`)}
              sx={{ whiteSpace: 'normal' }} // its German words are wider than the narrowest phone
            >
              {t('app.equipment.catalogue.categoryRules')}
            </Button>
          </Box>
          <FieldDefsEditor
            name="field_defs"
            legend={t('app.equipment.catalogue.fields')}
            defaultValue={stored.field_defs}
            types={fieldTypes.types}
            kept={{ types: KEPT_FIELDS, hint: t('app.equipment.catalogue.fieldKept') }}
          />
        </>
      )}
    </FormDialog>
  );
}
