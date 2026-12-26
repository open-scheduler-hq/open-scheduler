/**
 * What adds to a workspace's tree, or renames a group in it, in dialogs over it (tree.tsx): resources found by name,
 * several at once, and a group, each under the place that is chosen.
 */
import CloseOutlined from '@mui/icons-material/CloseOutlined';
import IconButton from '@mui/material/IconButton';
import { styled } from '@mui/material/styles';
import { useCallback, useEffect, useRef, useState } from 'react';
import { unwrap } from '../api/problems';
import type { NodeOut, ResourceOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Field, FieldGroup, SelectField } from '../ui/field';
import { firstControl } from '../ui/focus';
import { useFormState } from '../ui/form';
import { FormDialog } from '../ui/form-dialog';
import { ResourceSearch } from './resource-search';
import type { TreeRow } from './tree-shape';

/** Where a new entry goes: the tree's entries, and the one chosen last ('' for the top). */
export interface Places {
  rows: readonly TreeRow[];
  chosen: string;
  choose(id: string): void;
}

const labelOf = (data: FormData) => String(data.get('label') ?? '').trim();

function PlaceField(props: { places: Places }) {
  const { t } = useI18n();
  const { rows, chosen, choose } = props.places;
  return (
    <SelectField
      name="place"
      label={t('app.tree.place')}
      value={chosen}
      options={[
        { value: '', label: t('app.tree.topLevel') },
        // Indented as the tree is.
        ...rows.map((row) => ({
          value: row.node.id,
          label: `${'\u2003'.repeat(row.depth + 1)}${row.name || t('app.tree.unnamed')}`,
        })),
      ]}
      onChange={choose}
    />
  );
}

/** Only heard, as `.visually-hidden` (page.css) is: the search's own name stands there. */
const HEARD = { position: 'absolute', width: '1px', height: '1px', m: '-1px', p: 0, clipPath: 'inset(50%)' } as const;

const Picked = styled('ul')({
  listStyle: 'none',
  margin: '12px 0 0',
  padding: 0,
  border: '1px solid var(--mui-palette-divider)',
  borderRadius: 10,
  '& > li': {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '2px 4px 2px 12px',
    overflowWrap: 'anywhere',
  },
  '& > li + li': { borderTop: '1px solid var(--mui-palette-divider)' },
});

function PickResources(props: {
  picked: readonly ResourceOut[];
  /** The resources the tree holds. */
  there: ReadonlySet<string>;
  onChange(picked: readonly ResourceOut[]): void;
  /** It was sent with nothing picked. */
  missing: boolean;
}) {
  const { t } = useI18n();
  const { picked, there, onChange } = props;
  const { edited } = useFormState();
  const area = useRef<HTMLDivElement>(null);
  const toSearch = useCallback(() => {
    if (area.current) firstControl(area.current)?.focus();
  }, []);
  useEffect(() => {
    if (props.missing) toSearch();
  }, [props.missing, toSearch]);
  const change = (next: readonly ResourceOut[]) => {
    edited();
    onChange(next);
  };
  return (
    <FieldGroup
      name="resources"
      legend={t('app.admin.resources')}
      sx={{ '& > legend': HEARD }}
      {...(props.missing ? { error: t('app.tree.pickSome') } : {})}
    >
      <div ref={area}>
        <ResourceSearch
          label={t('app.tree.findResource')}
          off={({ id }) => {
            if (there.has(id)) return t('app.tree.inTree');
            return picked.some((each) => each.id === id) ? t('app.tree.picked') : undefined;
          }}
          onPick={(resource) => change([...picked, resource])}
        />
      </div>
      {picked.length > 0 && (
        <Picked>
          {picked.map((resource) => (
            <li key={resource.id}>
              {resource.name}
              <IconButton
                size="small"
                aria-label={t('app.tree.leaveOut', { name: resource.name })}
                onClick={() => {
                  change(picked.filter((each) => each !== resource));
                  // The button goes with its line.
                  toSearch();
                }}
              >
                <CloseOutlined fontSize="small" />
              </IconButton>
            </li>
          ))}
        </Picked>
      )}
    </FieldGroup>
  );
}

export function AddResourcesDialog(props: {
  workspace: string;
  places: Places;
  /** The resources the tree holds. */
  there: ReadonlySet<string>;
  /** These are in the tree now; `all`: what was picked is, and the dialog closes. */
  onAdded(resources: readonly ResourceOut[], entries: readonly NodeOut[], all: boolean): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const { library } = useClients();
  const [picked, setPicked] = useState<readonly ResourceOut[]>([]);
  const [missing, setMissing] = useState(false);

  const add = async () => {
    if (picked.length === 0) {
      setMissing(true);
      return false;
    }
    const entries: NodeOut[] = [];
    try {
      for (const resource of picked) {
        entries.push(
          await unwrap(
            library.POST('/v1/workspaces/{workspace_id}/nodes', {
              params: { path: { workspace_id: props.workspace } },
              body: { resource_id: resource.id, parent_id: props.places.chosen || null },
            }),
          ),
        );
      }
    } catch (error) {
      // What went in before stays in; the rest can be sent again.
      if (entries.length > 0) {
        props.onAdded(picked.slice(0, entries.length), entries, false);
        setPicked(picked.slice(entries.length));
      }
      throw error;
    }
    props.onAdded(picked, entries, true);
  };

  return (
    <FormDialog title={t('app.tree.addResources')} submit={t('app.tree.addIt')} onSubmit={add} onClose={props.onClose}>
      <PickResources
        picked={picked}
        there={props.there}
        missing={missing}
        onChange={(next) => {
          setPicked(next);
          setMissing(false);
        }}
      />
      <PlaceField places={props.places} />
    </FormDialog>
  );
}

export function AddGroupDialog(props: {
  workspace: string;
  places: Places;
  onAdded(entry: NodeOut, name: string): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const { library } = useClients();
  const add = async (data: FormData) => {
    const label = labelOf(data);
    const entry = await unwrap(
      library.POST('/v1/workspaces/{workspace_id}/nodes', {
        params: { path: { workspace_id: props.workspace } },
        body: { label, parent_id: props.places.chosen || null },
      }),
    );
    props.onAdded(entry, label);
  };
  return (
    <FormDialog
      title={t('app.tree.addGroup')}
      maxWidth="xs"
      submit={t('app.tree.addIt')}
      onSubmit={add}
      onClose={props.onClose}
    >
      <Field name="label" label={t('app.tree.groupName')} required autoComplete="off" />
      <PlaceField places={props.places} />
    </FormDialog>
  );
}

export function RenameGroupDialog(props: {
  entry: NodeOut;
  onRenamed(name: string): void;
  /** Its name is as it was. */
  onUnchanged(): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const { library } = useClients();
  const { entry } = props;
  const rename = async (data: FormData) => {
    const label = labelOf(data);
    if (label === entry.label) return props.onUnchanged();
    await unwrap(library.PATCH('/v1/nodes/{node_id}', { params: { path: { node_id: entry.id } }, body: { label } }));
    props.onRenamed(label);
  };
  return (
    <FormDialog
      title={t('app.tree.renameForm', { name: entry.label ?? '' })}
      maxWidth="xs"
      submit={t('app.save')}
      onSubmit={rename}
      onClose={props.onClose}
    >
      <Field
        name="label"
        label={t('app.tree.groupName')}
        required
        autoComplete="off"
        defaultValue={entry.label ?? ''}
      />
    </FormDialog>
  );
}
