/** The visitors' pages, for the routes: their script comes when one is opened (routing/on-demand.tsx). */
import { pagesOf } from '../routing/on-demand';

const visitors = pagesOf(() => import('./area'));

export const Book = visitors((pages) => pages.Book);
export const Visit = visitors((pages) => pages.Visit);
