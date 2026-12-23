# @open-scheduler/core

The headless part of [Open Scheduler](https://github.com/open-scheduler-hq/open-scheduler)'s UI, with no framework: the
typed client of the Open Scheduler REST API (generated from its OpenAPI document), timeline data for Bryntum Scheduler
Community, the workspace's stream of live changes (server-sent events), the booking form's logic, time zones, filtering
and grouping, and the translations (English and German).

`@open-scheduler/elements` and `@open-scheduler/react` are built on it; use it directly for a UI of your own.

```ts
import { createApiClient } from '@open-scheduler/core';

const client = createApiClient({ baseUrl: '/scheduler' });
const { data, error } = await client.GET('/v1/workspaces');
```

`@bryntum/scheduler-community` (8.0.2 or a later 8.0 patch) is an optional peer dependency, for the timeline's data.

The packages are on npm from 0.1.0 on; before that, build them from a checkout of the repository (`just build`)
and pack them (`pnpm pack` in `js/core`). See [Getting
started](https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/getting-started.md).

MIT licensed.
