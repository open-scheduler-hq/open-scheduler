# Contributing to Open Scheduler

Thank you for helping. Bug reports, ideas and pull requests are all welcome.

- **A bug or an idea:** open an issue; the forms ask for what helps. For a bigger change, talk it through in an issue
  before the pull request.
- **A vulnerability:** never in an issue. Report it privately, as [SECURITY.md](SECURITY.md) describes.

## Setting up

You need [uv](https://docs.astral.sh/uv/), Node 24 or newer, [pnpm](https://pnpm.io/) 10 and
[just](https://just.systems/), and Docker for the PostgreSQL tests:

```sh
just setup   # the Python and JS dependencies, and the browsers the end-to-end tests drive
just demo    # the library's demo with sample data on http://127.0.0.1:8000
just app     # the app on fresh data: open http://localhost:5173
```

## Checking a change

```sh
just lint      # ruff, pyright, Biome and the TypeScript checks
just test      # the Python tests on SQLite and the JS unit tests
just test-pg   # the Python tests on PostgreSQL too, in a throwaway container
just e2e       # the end-to-end tests
```

After changing an API route, `just gen-client` regenerates the OpenAPI documents and the TypeScript types from them.
[Working on Open Scheduler](docs/getting-started.md#working-on-open-scheduler) lists every command.

## How the code is written

- [CLAUDE.md](CLAUDE.md) is the agreed design, and [docs/specs](docs/specs) the specs it was built from. If a change
  goes against them, say so in the issue first.
- Tests come first for the rules engine; every endpoint has a test that one tenant can't reach another's data.
- Every text a person reads is in English and German, in the ICU message files.
- The web app's pages are made from its shared parts and its theme, in light and dark:
  [the web app's look](docs/developers/web-app.md) says where they are and what checks them.
- **Bryntum Community only:** the `@bryntum/*-community` packages, which are MIT. Never the `-core` or `-enterprise`
  packages, and never code copied from a paid tier ([docs/bryntum.md](docs/bryntum.md)).
- A plugin runs with the app's rights, so the docs tell people to **install only plugins they trust**. Keep it that way
  when you write about plugins.
- A change that users or hosts notice gets a line in [CHANGELOG.md](CHANGELOG.md), under `## [Unreleased]`.

## Releases

A tag `v<version>` publishes every package, the images and the Helm chart from one commit, signed, with no stored
token. [docs/developers/releasing.md](docs/developers/releasing.md) is the maintainers' guide: the one-time setup,
making a release, pre-releases, verifying one, and what to do when a job fails.

## Signing off your commits

Every commit carries a `Signed-off-by:` line with your name and email, which `git commit -s` adds. It says that you
agree to the [Developer Certificate of Origin](https://developercertificate.org/): you wrote the change, or have the
right to submit it under the project's license.

## License

Open Scheduler is [MIT licensed](LICENSE), and so is every contribution to it.
