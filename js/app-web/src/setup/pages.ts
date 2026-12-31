/** The first run's steps, for the routes: their script comes when they are opened (routing/on-demand.tsx). */
import { pagesOf } from '../routing/on-demand';

const start = pagesOf(() => import('./start'));

export const StartPage = start((pages) => pages.StartPage);
