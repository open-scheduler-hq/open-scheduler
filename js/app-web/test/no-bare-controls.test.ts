/**
 * The web app has no hand-made control left (M11 spec §1.1, §4): outside the shared parts (`src/ui`) no page draws a
 * button, a field, a list of choices, a table, a dialog or a folded part of the browser's own, and none asks for a
 * class of the styles from before MUI, which are gone. A plugin's own plain controls aren't in here: they come from
 * the plugin and get their look from `src/styles/plugins.css`.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..', 'src');
const UI = join(SRC, 'ui') + sep;

const BARE = new Set(['button', 'input', 'select', 'textarea', 'table', 'dialog', 'details']);

/** MUI's chip, and its list's button (the inbox's `Open`), draw a button's look themselves; any other part is bare. */
const DRAWN = new Set(['Chip', 'Open']);

/** The classes the old style files had rules for. The names `src/ui` gives its own parts (`field`) are among them. */
const OLD_CLASSES = new Set(
  `actions admin-actions admin-empty admin-list admin-section admin-toolbar booking-list booking-row booking-row-main
  booking-row-title booking-rows booking-status button card cards checkbox-field choice choice-hint choices
  confirm-inline danger decision-actions describe-it-status describe-it-text described disclosure disclosure-button
  disclosure-panel facts field field-error field-group field-hint form form-actions link-button link-list list-note
  menu-list narrow nested notice number page past-periods picked plain-list primary problem read-loading read-problem
  row-actions row-actions-menu rule rule-add rule-bound-controls rules settings settings-body settings-nav steps swatch
  tag tree tree-children type-name view-switch warning wide workspace-balances workspace-page workspace-toolbar
  workspace-view`.split(/\s+/),
);

/** Every source file of the app outside `src/ui`. */
const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .map((name) => join(SRC, name))
  .filter((path) => /\.tsx?$/.test(path) && !path.startsWith(UI));

/** What `text` draws by hand, each with its line: a bare control, however it is written, or an old class. */
function handMade(name: string, text: string): string[] {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const at = (node: ts.Node, what: string) =>
    found.push(`${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${what}`);
  /** The pieces of text in `node`: `"a"`, `on ? 'a b' : 'c'`, `` `a ${b}` ``. */
  const texts = (node: ts.Node): string[] => [
    ...(ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)
      ? [node.text]
      : []),
    ...node.getChildren().flatMap(texts),
  ];
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const attribute = (wanted: string) =>
        node.attributes.properties.find((one) => ts.isJsxAttribute(one) && one.name.getText() === wanted);
      const tag = node.tagName.getText();
      const type = attribute('type');
      if (BARE.has(tag) && !(tag === 'input' && type && texts(type).includes('hidden'))) at(node, `<${tag}>`);
      for (const name of DRAWN.has(tag) ? [] : ['component', 'as']) {
        const as = attribute(name);
        for (const element of as ? texts(as) : []) if (BARE.has(element)) at(node, `${name}="${element}"`);
      }
      const classes = attribute('className');
      for (const one of classes ? texts(classes).flatMap((value) => value.split(/\s+/)) : []) {
        if (OLD_CLASSES.has(one)) at(node, `class "${one}"`);
      }
    }
    if (ts.isCallExpression(node) && /^(styled|(React\.)?createElement)$/.test(node.expression.getText())) {
      const [element] = node.arguments;
      if (element && ts.isStringLiteralLike(element) && BARE.has(element.text))
        at(node, `${node.expression.getText()}('${element.text}')`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe('the pages', () => {
  it('draw no control of their own and ask for no old class', () => {
    expect(sources.length).toBeGreaterThan(100);
    expect(sources.flatMap((path) => handMade(relative(SRC, path), readFileSync(path, 'utf8')))).toEqual([]);
  });

  it('would be caught at it, however it is written', () => {
    const text = [
      'const Fold = styled("details")({});',
      'const a = <button type="button" className="button primary">Go</button>;',
      'const b = <input type="hidden" name="id" />;',
      'const c = <Box component="table" className={on ? "card special" : "other"} />;',
      '// <select> in a comment, and "<table>" in a text, are none',
      'const d = <Row as="button" />;',
      'const e = createElement("table");',
    ].join('\n');
    expect(handMade('x.tsx', text)).toEqual([
      "x.tsx:1 styled('details')",
      'x.tsx:2 <button>',
      'x.tsx:2 class "button"',
      'x.tsx:2 class "primary"',
      'x.tsx:4 component="table"',
      'x.tsx:4 class "card"',
      'x.tsx:6 as="button"',
      "x.tsx:7 createElement('table')",
    ]);
  });
});

describe('the styles from before MUI', () => {
  it('are gone; the plugins’ plain controls keep theirs', () => {
    expect(existsSync(join(SRC, 'styles', 'old'))).toBe(false);
    expect(readdirSync(join(SRC, 'styles')).sort()).toEqual(['index.css', 'plugins.css']);
  });
});
