import { describe, expect, it } from 'vitest';
import { createApiClient } from '../src/api/client';
import type { SeriesWrite } from '../src/api/types';
import { seriesMakerAllowed, TimelineController } from '../src/timeline/controller';
import { booking, fakeFetch, jsonResponse, problem, R1, S1, series, TYPE, timeline, WS } from './fixtures';

const FROM = new Date('2026-12-14T00:00:00Z');
const TO = new Date('2026-12-15T00:00:00Z');
const S2 = '0193a0a0-0000-7000-8000-0000000000f2';
const INPUT = {
  booking_type_id: TYPE,
  start: '2027-05-04T07:00:00Z',
  end: '2027-05-04T09:00:00Z',
  resources: [{ resource_id: R1 }],
  rule: 'FREQ=WEEKLY;COUNT=4;BYDAY=TU',
};

function seriesWrite(overrides: Partial<SeriesWrite> = {}): SeriesWrite {
  return { ...series(), bookings: [{ ...booking({ series_id: S1 }), warnings: [] }], skipped: [], ...overrides };
}

async function loaded(handler: (request: Request) => Response | Promise<Response>, allowed = {}) {
  const server = fakeFetch((request) =>
    request.url.includes('/timeline') ? jsonResponse({ ...timeline(), series_allowed: allowed }) : handler(request),
  );
  const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
  const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'UTC' });
  await controller.load(FROM, TO);
  // The requests after the load (a live view of the list).
  const requests = {
    map: <T>(f: (r: Request) => T) => server.requests.slice(1).map(f),
    at: (i: number) => server.requests[i + 1],
  };
  return { controller, requests };
}

describe('TimelineController: series (M5 spec §7)', () => {
  it('creates a series, or checks one with a dry run', async () => {
    const { controller, requests } = await loaded(() => jsonResponse(seriesWrite(), 201));
    const checked = await controller.createSeries(INPUT, { dryRun: true });
    const made = await controller.createSeries(INPUT);
    expect([checked.ok, made.ok]).toEqual([true, true]);
    expect(requests.map((r) => [r.method, new URL(r.url).pathname, new URL(r.url).search])).toEqual([
      ['POST', '/scheduler/v1/series', '?dry_run=true'],
      ['POST', '/scheduler/v1/series', ''],
    ]);
    expect(await requests.at(1)?.json()).toEqual(INPUT);
    if (made.ok) expect(made.series.id).toBe(S1);
  });

  it('gives a rejected series as a failure with its occurrences', async () => {
    const rejected = {
      ...problem(409, 'series.rejected'),
      occurrences: [
        {
          recurrence_id: '2027-05-11T07:00:00Z',
          start: '2027-05-11T07:00:00Z',
          end: '2027-05-11T09:00:00Z',
          problem: { status: 409, code: 'booking.conflict', detail: 'x', params: {} },
        },
      ],
    };
    const { controller } = await loaded(() => jsonResponse(rejected, 409));
    const result = await controller.createSeries(INPUT, { dryRun: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problem.occurrences?.map((o) => o.start)).toEqual(['2027-05-11T07:00:00Z']);
  });

  it('changes a series against the version the user saw, or checks the change', async () => {
    const { controller, requests } = await loaded(() => jsonResponse(seriesWrite({ version: 2 })));
    await controller.updateSeries(S1, { description: 'New', on_conflict: 'fail' }, { version: 1, dryRun: true });
    await controller.updateSeries(S1, { description: 'New', on_conflict: 'fail' }, { version: 1 });
    expect(
      requests.map((r) => [r.method, new URL(r.url).pathname, new URL(r.url).search, r.headers.get('if-match')]),
    ).toEqual([
      ['PATCH', `/scheduler/v1/series/${S1}`, '?dry_run=true', '"1"'],
      ['PATCH', `/scheduler/v1/series/${S1}`, '', '"1"'],
    ]);
  });

  it('reads a series', async () => {
    const { controller } = await loaded((request) =>
      new URL(request.url).pathname.endsWith(S1)
        ? jsonResponse(series(), 200, { etag: '"3"' })
        : jsonResponse(problem(404, 'not_found'), 404),
    );
    const found = await controller.getSeries(S1);
    expect(found.ok && found.series.rule).toBe('FREQ=WEEKLY;COUNT=4;BYDAY=TU');
    const missing = await controller.getSeries(S2);
    expect(missing.ok).toBe(false);
  });

  it('approves, declines, cancels and deletes a series with If-Match and a trimmed comment', async () => {
    const { controller, requests } = await loaded((request) =>
      request.method === 'DELETE' ? new Response(null, { status: 204 }) : jsonResponse(seriesWrite()),
    );
    expect((await controller.approveSeries(S1, '  ok  ', { version: 2 })).ok).toBe(true);
    expect((await controller.declineSeries(S1, '   ', { version: 2 })).ok).toBe(true);
    expect((await controller.cancelSeries(S1, undefined, { version: 3 })).ok).toBe(true);
    expect((await controller.removeSeries(S1, { version: 4 })).ok).toBe(true);
    expect(requests.map((r) => [r.method, new URL(r.url).pathname, r.headers.get('if-match')])).toEqual([
      ['POST', `/scheduler/v1/series/${S1}/approve`, '"2"'],
      ['POST', `/scheduler/v1/series/${S1}/decline`, '"2"'],
      ['POST', `/scheduler/v1/series/${S1}/cancel`, '"3"'],
      ['DELETE', `/scheduler/v1/series/${S1}`, '"4"'],
    ]);
    expect(await requests.at(0)?.json()).toEqual({ comment: 'ok' });
    expect(await requests.at(1)?.text()).toBe('');
  });

  it('knows what the user may do with a series: the read’s, then what a write since gives its maker', async () => {
    const { controller } = await loaded(
      (request) =>
        request.method === 'POST'
          ? jsonResponse(seriesWrite({ id: S2 }), 201)
          : jsonResponse(seriesWrite({ id: '0193a0a0-0000-7000-8000-0000000000f3' })),
      { [S1]: ['update', 'approve'] },
    );
    expect(controller.seriesAllowed(S1)).toEqual(['update', 'approve']);
    expect(controller.seriesAllowed(S2)).toEqual([]);
    await controller.createSeries(INPUT, { dryRun: true });
    expect(controller.seriesAllowed(S2)).toEqual([]); // a dry run made nothing
    await controller.createSeries(INPUT);
    expect(controller.seriesAllowed(S2)).toEqual(seriesMakerAllowed());
    await controller.updateSeries(S1, { rule: 'FREQ=DAILY;COUNT=2', on_conflict: 'fail' }, { version: 1 });
    expect(controller.seriesAllowed('0193a0a0-0000-7000-8000-0000000000f3')).toEqual(['update', 'approve']);
  });

  it('gives a network error as a failure', async () => {
    const { controller } = await loaded(() => {
      throw new TypeError('offline');
    });
    for (const call of [
      () => controller.createSeries(INPUT),
      () => controller.updateSeries(S1, { on_conflict: 'fail' }),
      () => controller.getSeries(S1),
      () => controller.cancelSeries(S1),
      () => controller.removeSeries(S1),
    ]) {
      const result = await call();
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.problem.code).toBe('network.error');
    }
  });
});
