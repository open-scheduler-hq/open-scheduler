/** People's pages and Locations, for the routes: their script comes when one is opened (routing/on-demand.tsx). */
import { pagesOf } from '../routing/on-demand';

const people = pagesOf(() => import('./area'), { wide: true });

export const ImportPage = people((pages) => pages.ImportPage);
export const ListsPage = people((pages) => pages.ListsPage);
export const LocationsPage = people((pages) => pages.LocationsPage);
export const PeopleRoute = people((pages) => pages.PeopleRoute);
