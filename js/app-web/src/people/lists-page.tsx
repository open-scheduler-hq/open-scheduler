/**
 * The teams' lists (`/o/<id>/people/lists`, M10 spec §4.1), for people managers: the options of Team, Job role and
 * Skills, added, renamed and removed. An option keeps its value when renamed; a new one's value is its name. One save
 * reads the Person type again and applies these changes to the options it has then, so an option someone else added
 * meanwhile stays; every other field is sent as it was read (the server lets a people manager change options only).
 */
import CloseOutlined from '@mui/icons-material/CloseOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormLabel from '@mui/material/FormLabel';
import IconButton from '@mui/material/IconButton';
import OutlinedInput from '@mui/material/OutlinedInput';
import { styled } from '@mui/material/styles';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { FRAMED } from '../admin/rows';
import { problemOf, unwrap } from '../api/problems';
import type { ResourceTypeOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { useClients } from '../session/session';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { BackToPeople } from './back-to-people';
import { canWritePeople, useDirectory } from './directory';
import { Plain } from './parts';
import { fieldLabel, PERSON_TYPE, usePersonType } from './person-type';

const LISTS = ['team', 'job_role', 'skills'] as const;
type ListKey = (typeof LISTS)[number];

/** An option as edited: `value` null for one added here. */
interface Edited {
  id: number;
  value: string | null;
  label: string;
}

let next = 0;
const fresh = () => {
  next += 1;
  return next;
};

function editedOf(type: ResourceTypeOut): Record<ListKey, Edited[]> {
  const of = (key: ListKey) =>
    (type.field_defs.find((def) => def.key === key)?.options ?? []).map((option) => ({
      id: fresh(),
      value: option.value,
      label: option.label,
    }));
  return { team: of('team'), job_role: of('job_role'), skills: of('skills') };
}

/** The options `now` has after the edits made to `read`: removed, renamed and added ones applied. */
export function applyEdits(
  read: readonly { value: string; label: string }[],
  edited: readonly Edited[],
  now: readonly { value: string; label: string }[],
): { value: string; label: string }[] {
  const kept = new Map(edited.filter((item) => item.value !== null).map((item) => [item.value, item.label.trim()]));
  const removed = new Set(read.map((option) => option.value).filter((value) => !kept.has(value)));
  const result = now
    .filter((option) => !removed.has(option.value))
    .map((option) => ({ value: option.value, label: kept.get(option.value) ?? option.label }));
  for (const item of edited.filter((entry) => entry.value === null)) {
    const label = item.label.trim();
    if (result.some((option) => option.label.toLowerCase() === label.toLowerCase())) continue;
    let value = label;
    for (let count = 2; result.some((option) => option.value === value); count += 1) value = `${label} ${count}`;
    result.push({ value, label });
  }
  return result;
}

/** The three lists side by side while they fit. */
const Lists = styled('div')({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(18rem, 100%), 1fr))',
  alignItems: 'start',
  gap: 16,
  maxWidth: '80rem',
});

/** A name and what can be done with it. */
const Entry = styled('div')({
  display: 'flex',
  alignItems: 'center',
  gap: 4,
});

export function ListsPage() {
  const { t, translator } = useI18n();
  const { org = '' } = useParams();
  usePlugins(org);
  const { library } = useClients();
  const directory = useDirectory();
  const type = usePersonType();
  const [lists, setLists] = useState<Record<ListKey, Edited[]> | null>(null);
  const [adding, setAdding] = useState<Record<ListKey, string>>({ team: '', job_role: '', skills: '' });
  const [problem, setProblem] = useState<Problem | string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [read, setRead] = useState<ResourceTypeOut | null>(null);

  useEffect(() => {
    if (type.data && !read) {
      setRead(type.data);
      setLists(editedOf(type.data));
    }
  }, [type.data, read]);

  if (directory && !canWritePeople(directory)) {
    return (
      <Page title={t('app.people.lists.title')} wide>
        <BackToPeople />
        <Notice kind="info">{t('app.people.lists.managersOnly')}</Notice>
      </Page>
    );
  }

  const label = (key: ListKey) => fieldLabel(read, key, t);
  const change = (key: ListKey, update: (items: Edited[]) => Edited[]) => {
    setNote(null);
    setLists((before) => (before ? { ...before, [key]: update(before[key]) } : before));
  };

  const save = async () => {
    if (!lists || !read) return;
    setNote(null);
    for (const key of LISTS) {
      const names = lists[key].map((item) => item.label.trim());
      if (names.some((name) => name === '')) return setProblem(t('app.people.lists.empty', { list: label(key) }));
      const twice = names.find(
        (name, index) => names.findIndex((other) => other.toLowerCase() === name.toLowerCase()) !== index,
      );
      if (twice) return setProblem(t('app.people.lists.twice', { list: label(key), name: twice }));
    }
    setProblem(null);
    setBusy(true);
    try {
      const now = (
        await unwrap(library.GET('/v1/resource-types', { params: { query: { external_id: PERSON_TYPE, limit: 1 } } }))
      ).items[0];
      if (!now) throw new Error('the Person type is gone');
      const field_defs = now.field_defs.map((def) => {
        if (!(LISTS as readonly string[]).includes(def.key)) return def;
        const key = def.key as ListKey;
        const before = read.field_defs.find((item) => item.key === key)?.options ?? [];
        return { ...def, options: applyEdits(before, lists[key], def.options ?? []) };
      });
      const saved = await unwrap(
        library.PATCH('/v1/resource-types/{resource_type_id}', {
          params: { path: { resource_type_id: now.id } },
          body: { field_defs },
        }),
      );
      setRead(saved);
      setLists(editedOf(saved));
      setNote(t('app.people.saved'));
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setProblem(found.problem);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title={t('app.people.lists.title')} subtitle={t('app.people.lists.hint')} wide>
      <BackToPeople />
      <Loaded loading={type.loading && !lists} problem={type.problem} reload={type.reload}>
        {lists && (
          <>
            <Lists>
              {LISTS.map((key) => (
                <Box component="fieldset" key={key} sx={{ ...FRAMED, minWidth: 0, m: 0 }}>
                  <FormLabel component="legend">{label(key)}</FormLabel>
                  {lists[key].length === 0 && (
                    <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                      {t('app.people.lists.none')}
                    </Typography>
                  )}
                  <Plain>
                    {lists[key].map((item, index) => (
                      <Entry as="li" key={item.id}>
                        <OutlinedInput
                          value={item.label}
                          sx={{ flex: '1 1 0', minWidth: 0 }}
                          slotProps={{ input: { 'aria-label': `${label(key)} ${index + 1}`, maxLength: 200 } }}
                          onChange={(event) => {
                            const { value } = event.target;
                            change(key, (items) =>
                              items.map((entry) => (entry.id === item.id ? { ...entry, label: value } : entry)),
                            );
                          }}
                        />
                        <Tooltip title={t('app.people.lists.remove', { name: item.label, list: label(key) })}>
                          <IconButton
                            onClick={() => change(key, (items) => items.filter((entry) => entry.id !== item.id))}
                          >
                            <CloseOutlined fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </Entry>
                    ))}
                  </Plain>
                  <Box
                    component="form"
                    sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1.5 }}
                    onSubmit={(event) => {
                      event.preventDefault();
                      const name = adding[key].trim();
                      if (!name) return;
                      change(key, (items) => [...items, { id: fresh(), value: null, label: name }]);
                      setAdding((before) => ({ ...before, [key]: '' }));
                    }}
                  >
                    <OutlinedInput
                      value={adding[key]}
                      slotProps={{
                        input: { 'aria-label': t('app.people.lists.newIn', { list: label(key) }), maxLength: 200 },
                      }}
                      sx={{ flex: '1 1 8rem', minWidth: 0 }}
                      onChange={(event) => {
                        const { value } = event.target;
                        setAdding((before) => ({ ...before, [key]: value }));
                      }}
                    />
                    <Button type="submit">{t('app.people.lists.addTo', { list: label(key) })}</Button>
                  </Box>
                </Box>
              ))}
            </Lists>
            <Box sx={{ display: 'grid', justifyItems: 'start', gap: 2, mt: 3 }}>
              {problem && (
                <Notice kind="error">
                  {typeof problem === 'string' ? problem : translator.formatProblem(problem)}
                </Notice>
              )}
              {note && (
                <Notice kind="success" role="status">
                  {note}
                </Notice>
              )}
              <Button variant="contained" color="primary" disabled={busy} onClick={() => void save()}>
                {t('app.people.lists.save')}
              </Button>
            </Box>
          </>
        )}
      </Loaded>
    </Page>
  );
}
