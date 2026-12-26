/**
 * A category's form in the Catalogue (`?category=<id>|new`, M10 spec §6.3). A new one has a name and a kind, the
 * preset that gives it its first fields and rules, in the page's language; another category's name is said at the
 * field. A saved one has its name (renamed with its booking type and own hours, one write of the plugin's) and its
 * fields, saved as its type's definitions only: a change that could show a private field's values to more people is
 * the organization's administrators' alone, and the picture and Responsible keep their keys and types: their rows
 * offer no Remove and say why (the server refuses such a change too). Its rules and hours are in Settings. An id that
 * isn't one of Equipment's categories (another type's) is said to be none.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { FieldDefsEditor, fieldDefsOf, sameFieldDefs, useFieldTypes } from '../../admin/field-defs';
import { useFocusLater } from '../../admin/list';
import { formProblem } from '../../admin/refusal';
import { StatusLine } from '../../admin/status-line';
import { problemOf, unwrap } from '../../api/problems';
import type { ResourceTypeOut } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Empty } from '../../ui/empty';
import { Field, SelectField } from '../../ui/field';
import { Form } from '../../ui/form';
import { Loaded } from '../../ui/loaded';
import type { CatalogueViewProps } from './catalogue';
import type { Preset } from './data';
import { catalogueHref, equipmentHref, useSaid, ViewHead } from './view';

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

export function CategoryForm(props: CatalogueViewProps) {
  const { t } = useI18n();
  const [search] = useSearchParams();
  const id = search.get('category') ?? '';
  const isNew = id === 'new';
  return (
    <>
      <ViewHead
        title={t(isNew ? 'app.equipment.admin.newCategory' : 'app.equipment.admin.category')}
        back={t('app.equipment.catalogue.back')}
        to={catalogueHref(props.organization)}
      />
      {isNew ? <NewCategory view={props} /> : <SavedCategory key={id} view={props} id={id} />}
    </>
  );
}

function NewCategory(props: { view: CatalogueViewProps }) {
  const { t, language } = useI18n();
  const { products } = useClients();
  const navigate = useNavigate();
  const { view } = props;

  const create = async (form: FormData) => {
    const name = nameOf(form);
    const preset = String(form.get('preset') ?? 'loan') as Preset;
    const made = await unwrap(
      products.POST('/v1/plugins/products/equipment/categories', { body: { name, preset, language } }),
    );
    view.reload?.();
    navigate(catalogueHref(view.organization, `?category=${encodeURIComponent(made.resource_type_id)}`), {
      replace: true,
      state: { said: t('app.equipment.catalogue.categoryAdded', { name: made.name }) },
    });
  };

  return (
    <Form onSubmit={create} submit={t('app.equipment.catalogue.createCategory')} codeFields={NAME_TAKEN}>
      <Field name="name" label={t('app.equipment.catalogue.name')} required autoComplete="off" />
      <SelectField
        name="preset"
        label={t('app.equipment.catalogue.kind')}
        hint={t('app.equipment.catalogue.kindHint')}
        options={PRESETS.map((preset) => ({ value: preset, label: t(`app.equipment.catalogue.kind.${preset}`) }))}
        defaultValue="loan"
      />
    </Form>
  );
}

function SavedCategory(props: { view: CatalogueViewProps; id: string }) {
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
  const said = useSaid();
  const [type, setType] = useState<ResourceTypeOut | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [note, setNote] = useState<string | null | undefined>(undefined);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const category = view.data.allCategories.find((each) => each.id === id);
  const stored = type ?? read.data;
  const shownName = name ?? category?.name ?? stored?.name ?? '';

  useEffect(() => {
    if (said) statusLine.current?.focus();
  }, [said]);

  const say = (text: string) => {
    setNote(text);
    later(() => statusLine.current?.focus());
  };

  const rename = async (form: FormData) => {
    const next = nameOf(form);
    setNote(null);
    if (next === shownName) {
      say(t('app.admin.unchanged'));
      return;
    }
    const answer = await unwrap(
      products.PATCH('/v1/plugins/products/equipment/categories/{resource_type_id}', {
        params: { path: { resource_type_id: id } },
        body: { name: next },
      }),
    );
    setName(answer.name);
    view.reload?.();
    say(t('app.admin.saved'));
  };

  const saveFields = async (form: FormData) => {
    if (!stored) return;
    setNote(null);
    const defs = fieldDefsOf(form, 'field_defs', stored.field_defs);
    if (sameFieldDefs(defs, stored.field_defs)) {
      say(t('app.admin.unchanged'));
      return;
    }
    try {
      setType(
        await unwrap(
          library.PATCH('/v1/resource-types/{resource_type_id}', {
            params: { path: { resource_type_id: id } },
            body: { field_defs: defs },
          }),
        ),
      );
    } catch (error) {
      // A change that could show a private field's values to more people is `tenant.admin`'s (M10 spec §3.2): an
      // equipment admin may change the rest, so any refusal here is one the organization's administrators can make.
      if (problemOf(error).problem.status === 403) {
        throw formProblem([{ path: ['field_defs'], code: 'app.equipment.catalogue.fieldsAdminOnly' }]);
      }
      throw error;
    }
    say(t('app.admin.saved'));
  };

  // Another type (Person) isn't a category; one just added is in Equipment's data once that is read again.
  if (read.problem?.status === 404 || (read.data && !category && !view.reloading)) {
    return <Empty title={t('app.equipment.catalogue.categoryGone')} />;
  }

  return (
    <>
      <StatusLine ref={statusLine}>{note === undefined ? said : note}</StatusLine>
      {category && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 20px', mb: 2.5 }}>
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
      )}
      <Loaded
        loading={(read.loading && !stored) || (!category && view.reloading === true)}
        problem={read.problem}
        reload={read.reload}
      >
        {stored && (
          // The fields' form as wide as the page: a field's definition is a line there.
          <Box sx={{ display: 'grid', gap: 4, '& > form + form': { maxWidth: 'none' } }}>
            <Form
              key={`name:${shownName}`}
              label={t('app.equipment.catalogue.nameForm')}
              onSubmit={rename}
              submit={t('app.save')}
              codeFields={NAME_TAKEN}
            >
              <Field
                name="name"
                label={t('app.equipment.catalogue.name')}
                required
                autoComplete="off"
                defaultValue={shownName}
              />
            </Form>
            <Form
              key={JSON.stringify(stored.field_defs)}
              label={t('app.equipment.catalogue.fieldsForm')}
              onSubmit={saveFields}
              submit={t('app.save')}
              codeFields={{ 'products.field_kept': 'field_defs' }}
            >
              <FieldDefsEditor
                name="field_defs"
                legend={t('app.equipment.catalogue.fields')}
                defaultValue={stored.field_defs}
                types={fieldTypes.types}
                kept={{ types: KEPT_FIELDS, hint: t('app.equipment.catalogue.fieldKept') }}
              />
            </Form>
          </Box>
        )}
      </Loaded>
    </>
  );
}
