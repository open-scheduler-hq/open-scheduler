/**
 * "Print QR codes" (`/o/:org/admin/advanced/workspaces/:ws/qr`; M8 spec §6.2): a code per resource of
 * the workspace's tree, or of a group of it, each with its name and the address it holds, laid out for A4 or Letter.
 *
 * The codes come from `GET /api/app/v1/qr-sheet.svg` through the app's client (an `<img>` would send no organization
 * header). The answer is read, never put into the page as markup: each `<symbol>` gives its title, its `viewBox`, its
 * path and its `data-link`, and the page draws them itself. The paper size is a class on the sheet picking a named
 * `@page` rule; print hides everything around the sheet.
 * When the codes hold a loopback address, the page warns that a phone can't open them.
 */
import Button from '@mui/material/Button';
import GlobalStyles from '@mui/material/GlobalStyles';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { type ReactNode, useState } from 'react';
import { unwrap } from '../api/problems';
import type { NodeOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { SelectField } from '../ui/field';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { useWorkspaceAdmin, WorkspaceSection } from './workspace-layout';

export const PAPERS = ['a4', 'letter'] as const;
type Paper = (typeof PAPERS)[number];

export interface Code {
  resource: string;
  name: string;
  link: string;
  viewBox: string;
  path: string;
}

/** The sheet's codes, from its `<symbol>` elements alone; anything else in the answer is left out. */
export function readCodes(svg: string): Code[] {
  const document = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const codes: Code[] = [];
  for (const symbol of document.querySelectorAll('symbol')) {
    const id = symbol.getAttribute('id') ?? '';
    if (!id.startsWith('qr-')) continue;
    codes.push({
      resource: id.slice(3),
      name: symbol.querySelector('title')?.textContent ?? '',
      link: symbol.getAttribute('data-link') ?? '',
      viewBox: symbol.getAttribute('viewBox') ?? '0 0 0 0',
      path: symbol.querySelector('path')?.getAttribute('d') ?? '',
    });
  }
  return codes;
}

/** Whether a phone could open the address: not `localhost`, nor a loopback address. */
export function isLoopback(link: string): boolean {
  let host: string;
  try {
    host = new URL(link).hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * The groups of the tree (its label nodes), each named with its ancestors joined by `separator` (Advanced's " › ";
 * Equipment names a place as its Catalogue and its CSV files do), in tree order.
 */
export function groupsOf(nodes: readonly NodeOut[], separator = ' › '): { id: string; name: string }[] {
  const children = new Map<string | null, NodeOut[]>();
  for (const node of nodes) {
    const siblings = children.get(node.parent_id ?? null) ?? [];
    siblings.push(node);
    children.set(node.parent_id ?? null, siblings);
  }
  for (const siblings of children.values()) siblings.sort((a, b) => a.position - b.position);
  const found: { id: string; name: string }[] = [];
  const walk = (parent: string | null, path: string[]) => {
    for (const node of children.get(parent) ?? []) {
      if (node.label === null || node.label === undefined) continue;
      const names = [...path, node.label];
      found.push({ id: node.id, name: names.join(separator) });
      walk(node.id, names);
    }
  };
  walk(null, []);
  return found;
}

/** The papers, and what isn't printed: the app around the page, the page's headings and the controls. */
const PRINT = (
  <GlobalStyles
    styles={{
      '@page qr-a4': { size: 'A4', margin: '10mm' },
      '@page qr-letter': { size: 'letter', margin: '0.4in' },
      '@media print': {
        'body:has(.qr-sheet) :is(header, nav, h1, .back-link, .qr-controls, .equipment-qr > h2)': { display: 'none' },
      },
    }}
  />
);

/** The controls' bar: each choice a field with its label above it, its bottom in line with Print's. */
const Controls = styled('div')({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'end',
  gap: '12px 16px',
  marginBottom: 24,
  '& > .field': { flex: '0 1 16rem', minWidth: '10rem' },
  '& > :is(p, .qr-warning)': { flexBasis: '100%', margin: 0 },
});

const Sheet = styled('div')({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(42mm, 1fr))',
  gap: '6mm',
  '&.paper-a4': { page: 'qr-a4' },
  '&.paper-letter': { page: 'qr-letter' },
  '@media print': { color: '#000', background: '#fff' },
});

const Figure = styled('figure')(({ theme }) => ({
  margin: 0,
  textAlign: 'center',
  breakInside: 'avoid',
  // The code's own white ground is its quiet zone: rounded, it still has all of it.
  '& svg': { display: 'block', width: '100%', height: 'auto', borderRadius: 6, shapeRendering: 'crispEdges' },
  '& figcaption': { display: 'grid', gap: 2, marginTop: 6, fontSize: '0.8125rem' },
  '& .qr-name': { fontWeight: 600, overflowWrap: 'anywhere' },
  '& .qr-link': {
    color: (theme.vars ?? theme).palette.text.secondary,
    fontSize: '0.6875rem',
    overflowWrap: 'anywhere',
    '@media print': { color: 'inherit' },
  },
}));

function QrCode(props: { code: Code }) {
  const { code } = props;
  return (
    <Figure>
      <svg viewBox={code.viewBox} role="img" aria-label={code.name}>
        <rect width="100%" height="100%" fill="#fff" />
        <path d={code.path} fill="#000" />
      </svg>
      <figcaption>
        <span className="qr-name">{code.name}</span>
        <span className="qr-link">{code.link}</span>
      </figcaption>
    </Figure>
  );
}

/**
 * The sheet of `workspace`'s codes, or of the group `node` (null: the whole tree): the paper, Print and the loopback
 * warning in the controls' bar after `children` (the page's own controls), then the codes. Advanced's page and
 * Equipment's Catalogue draw it.
 */
export function QrSheet(props: { workspace: string; node: string | null; children?: ReactNode }) {
  const { t } = useI18n();
  const { app } = useClients();
  const { workspace, node } = props;
  const [paper, setPaper] = useState<Paper>('a4');
  const codes = useApi(
    async (signal) => {
      const text = await unwrap(
        app.GET('/v1/qr-sheet.svg', {
          params: { query: { workspace, ...(node ? { node } : {}) } },
          parseAs: 'text',
          signal,
        }),
      );
      return readCodes(text as unknown as string);
    },
    [app, workspace, node],
  );
  const loopback = codes.data?.some((code) => isLoopback(code.link)) ?? false;
  return (
    <>
      {PRINT}
      <Controls className="qr-controls">
        {props.children}
        <SelectField
          name="paper"
          label={t('app.qr.paper')}
          options={PAPERS.map((size) => ({ value: size, label: t(`app.qr.paper.${size}`) }))}
          value={paper}
          onChange={(value) => setPaper(value as Paper)}
        />
        <Button variant="contained" color="primary" onClick={() => window.print()}>
          {t('app.qr.print')}
        </Button>
        {loopback && (
          <Notice kind="warning" role="alert" className="qr-warning">
            {t('app.qr.loopback')}
          </Notice>
        )}
      </Controls>
      <Loaded loading={codes.loading} problem={codes.problem} reload={codes.reload}>
        <Sheet className={`qr-sheet paper-${paper}`}>
          {codes.data?.length === 0 ? (
            <p>{t('app.qr.none')}</p>
          ) : (
            codes.data?.map((code) => <QrCode key={code.resource} code={code} />)
          )}
        </Sheet>
      </Loaded>
    </>
  );
}

export function QrSheetPage() {
  const { t } = useI18n();
  const { workspace } = useWorkspaceAdmin();
  const { library } = useClients();
  const [node, setNode] = useState('');
  const nodes = useApi(
    (signal) =>
      unwrap(
        library.GET('/v1/workspaces/{workspace_id}/nodes', {
          params: { path: { workspace_id: workspace.id } },
          signal,
        }),
      ),
    [library, workspace.id],
  );
  const groups = groupsOf(nodes.data ?? []);
  return (
    <WorkspaceSection label="app.workspaceAdmin.qr">
      <QrSheet workspace={workspace.id} node={node || null}>
        <Typography>{t('app.qr.intro')}</Typography>
        <SelectField
          name="part"
          label={t('app.qr.part')}
          options={[
            { value: '', label: t('app.qr.wholeTree') },
            ...groups.map((group) => ({ value: group.id, label: group.name })),
          ]}
          value={node}
          onChange={setNode}
        />
      </QrSheet>
    </WorkspaceSection>
  );
}
