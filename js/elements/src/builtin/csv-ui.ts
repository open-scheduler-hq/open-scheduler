/**
 * The built-in UI plugin of the `csv` server plugin (M4 spec §11, §12.7): "Export CSV" in the toolbar saves the
 * bookings of the visible range as a file. It fetches the file through the element's API client, so cookies and
 * header sign-in both work, and saves it under the name the server gives. A host that wants another button adds its
 * own toolbar action with the id `csv.export`, which takes this one's place.
 */
import {
  networkProblem,
  type Problem,
  problemFromResponse,
  type UiPlugin,
  type ViewContext,
} from '@open-scheduler/core';
import { attachmentName, csvQuery, saveDownload } from '../download';

const NAME = 'csv-ui';
/** The name of a file whose answer gives none (a proxy dropped the header, or CORS hides it). */
const FALLBACK_NAME = 'bookings.csv';

export const csvUi: UiPlugin = {
  name: NAME,
  register(registry) {
    registry.add('toolbarActions', {
      id: 'csv.export',
      plugin: NAME,
      requires: 'csv',
      label: 'ui.csv.export',
      // The bookings of a range: a view without one (the approvals inbox) has nothing to export.
      visible: (ctx) => ctx.range !== null,
      run: exportBookings,
    });
  },
};

/**
 * The bookings of the visible range, in the view's language and zone (the times the user sees): German spreadsheets
 * read semicolons, so German asks for them, and for the decimal comma that comes with them. A refusal or a failed
 * request is told in a toast.
 */
async function exportBookings(ctx: ViewContext): Promise<void> {
  const range = ctx.range;
  if (!range) return;
  let file: { blob: Blob; name: string } | Problem;
  try {
    const answer = await ctx.client.GET('/v1/plugins/csv/bookings', {
      params: {
        query: {
          workspace_id: ctx.workspaceId,
          from: range.start.toISOString(),
          to: range.end.toISOString(),
          ...csvQuery(ctx.translator.locale),
          time_zone: ctx.translator.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      },
      parseAs: 'blob',
    });
    const disposition = answer.response.headers.get('Content-Disposition');
    file =
      answer.data === undefined
        ? problemFromResponse(answer.response, answer.error)
        : { blob: answer.data, name: attachmentName(disposition) ?? FALLBACK_NAME };
  } catch (error) {
    file = networkProblem(error);
  }
  if ('code' in file) {
    ctx.toast(ctx.translator.formatProblem(file), 'error');
    return;
  }
  saveDownload(file.blob, file.name);
}
