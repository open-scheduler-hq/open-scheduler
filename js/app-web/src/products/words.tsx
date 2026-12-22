/**
 * The products' words (M10 spec §9): what the elements and the library say of bookings, types and resources, said as a
 * product says it. A product's texts are the app's, under `app.<product>.words.<code>`, each for the code it replaces.
 *
 * - `productWords`: the replaced codes with a product's texts.
 * - `productRegistry`: a registry for the elements a product's page shows, with its words over the base's texts.
 * - `ProductWords`: the words of the product a workspace belongs to (§2.4), for pages every product shares: under it the
 *   texts say what the product says; the engine's words for a workspace of the organization's own. Times stay in the
 *   viewer's zone: a page that shows a product's times (a booking's page) gives its zone to `WordsProvider` with
 *   `productWords` instead (§6.3).
 */
import type { Messages, Registry } from '@open-scheduler/core';
import type { ReactNode } from 'react';
import { appMessages } from '../i18n';
import { useI18n, WordsProvider } from '../i18n/provider';
import { useShell } from './shell-data';

type Language = 'en' | 'de';

const LANGUAGES = ['en', 'de'] as const;

/** Where each product's words are, by product id. */
const PREFIXES: Readonly<Record<string, string>> = {
  'products.leave': 'app.leave.words.',
  'products.equipment': 'app.equipment.words.',
  'products.planning': 'app.planning.words.',
};

function wordsOf(prefix: string, language: Language): Messages {
  return Object.fromEntries(
    Object.entries(appMessages[language])
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, text]) => [key.slice(prefix.length), text]),
  );
}

const WORDS: ReadonlyMap<string, Readonly<Record<Language, Messages>>> = new Map(
  Object.entries(PREFIXES).map(([product, prefix]) => [
    product,
    { en: wordsOf(prefix, 'en'), de: wordsOf(prefix, 'de') },
  ]),
);
const NONE: Messages = {};

/** The codes `product` replaces, with its texts; the same object each time; none for a product without words. */
export function productWords(product: string, language: Language): Messages {
  return WORDS.get(product)?.[language] ?? NONE;
}

const forks = new Map<string, WeakMap<Registry, Registry>>();

/**
 * `base` with `product`'s words after its own texts, for the elements a product's page shows: everything else, also
 * what is added later, is `base`'s. One per product and `base`, so an element doesn't start over with each render.
 */
export function productRegistry(product: string, base: Registry): Registry {
  let made = forks.get(product);
  if (!made) {
    made = new WeakMap();
    forks.set(product, made);
  }
  const found = made.get(base);
  if (found) return found;
  const words = LANGUAGES.map((locale) => ({
    id: `${PREFIXES[product] ?? product}${locale}`,
    plugin: 'app',
    locale,
    entries: productWords(product, locale),
  }));
  const fork: Registry = {
    use: (plugin) => base.use(plugin),
    add: (point, contribution) => base.add(point, contribution),
    list(point, active) {
      const listed = base.list(point, active);
      return point === 'messages' ? [...listed, ...(words as unknown as typeof listed)] : listed;
    },
    subscribe: (callback) => base.subscribe(callback),
    attempt: (contribution, run) => base.attempt(contribution, run),
  };
  made.set(base, fork);
  return fork;
}

/** The app's own components under it speak as `product` does. */
export function InProductWords(props: { product: string; children: ReactNode }) {
  const { language } = useI18n();
  return <WordsProvider messages={productWords(props.product, language)}>{props.children}</WordsProvider>;
}

/** The product `workspace` belongs to, among those the person sees; null for none. */
export function useProductOf(workspace: string | undefined): string | null {
  return useShell()?.shown.find((item) => item.workspace === workspace)?.product.id ?? null;
}

export function ProductWords(props: { workspace: string | undefined; children: ReactNode }) {
  const { language } = useI18n();
  const product = useProductOf(props.workspace);
  return <WordsProvider messages={product ? productWords(product, language) : NONE}>{props.children}</WordsProvider>;
}
