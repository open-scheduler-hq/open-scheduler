/**
 * `@open-scheduler/elements/plugins`: the built-in UI plugins (`csv` and `ics`, M4 spec §11, §12.7; the `ics` user
 * settings panel, M7 part F) without Bryntum, an element or the default registry: for a host that shows them outside
 * the elements, such as its own settings screens, without loading the timeline. Nothing is registered: `use` them on
 * the registry the host reads (the main entry puts them on the default registry).
 */
export { csvUi } from './builtin/csv-ui';
export { icsUi } from './builtin/ics-ui';
export { attachmentName, csvQuery, saveDownload } from './download';
