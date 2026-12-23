# open-scheduler-app

**Open Scheduler, the app**: self-hosted scheduling for people and things, built on the [Open Scheduler
library](https://github.com/open-scheduler-hq/open-scheduler/tree/main/python/open-scheduler) like any other host. It
adds organizations, accounts and sessions (passwords, any OIDC provider, a second factor), email, invitations, first-run
setup, admin screens, and the web app: a timeline, a calendar and a list, approvals, notifications, in English and
German, on phones too. It includes the template packs (vacation, equipment booking, project staffing) and the optional
AI, with your own key.

Run it with `open-scheduler app serve`, in its container image, with Docker Compose or with the Helm chart:
[Self-hosting](https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/self-hosting.md) covers each. The
package is on PyPI from 0.1.0 on; before that, build it from a checkout of the repository (the wheel's build runs
the web app's build, which needs pnpm).

The wheel bundles the web app's JavaScript, which includes Bryntum Scheduler, Grid and Calendar Community, React and
other packages; their licenses are in `open_scheduler_app/web_dist/THIRD_PARTY_NOTICES.md`.

MIT licensed.
