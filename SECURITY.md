# Security policy

Open Scheduler holds sign-ins, sessions, API tokens, sealed secrets and, in absence planning, health data such as
sick leave. Thank you for helping keep it safe.

## Supported versions

Open Scheduler is in its 0.x series. Security fixes go into the latest release only; please upgrade to it before
reporting.

| Version | Supported |
|---|---|
| latest 0.x release | yes |
| older releases | no |

## Reporting a vulnerability

Please **don't open a public issue** for a vulnerability. Report it privately through GitHub's private vulnerability
reporting: on the repository's page, open the **Security** tab and choose **Report a vulnerability**. Only the
maintainers see the report.

Please include what you can of:

- the version (or commit) and how it runs: the app's image, Docker Compose, Helm, the engine, or the library embedded
  in another app;
- what an attacker can do, and what they need first (an account, a role, network access);
- the steps to reproduce it, or a proof of concept;
- whether you'd like to be credited, and under which name.

## What to expect

- We acknowledge a report within a week, and keep you informed while we work on it.
- We fix confirmed vulnerabilities in a new release and publish a GitHub security advisory with it, crediting you if
  you wish.
- Please give us a reasonable time to release a fix before you disclose the issue; we'll agree on a date with you.

Plugins you install run with the app's rights: install only plugins you trust. A vulnerability in a third-party
plugin belongs to its authors.
