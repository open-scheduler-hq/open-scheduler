# AI in Open Scheduler

Open Scheduler's AI features are optional and bring-your-own-key: they use a model you choose, through your own
provider account or your own server, and **everything works without them**. AI is off until an admin adds a key. The
AI only suggests; a person reviews and confirms, and nothing it proposes goes past the rules or the person's
permissions. Your own key's use is never metered by us: the counts below are your view of your provider's bill.

> **Status:** the providers, the settings, the limits and the counts are in place, with "Test" on both screens, and so
> are AI workspace setup, booking from a sentence and the MCP server for assistants.

The AI is the built-in plugin `ai` (the package `open-scheduler-ai`). The app installs it. A host of the library or the
engine installs it with `pip install 'open-scheduler-ai[anthropic,openai]'`.

- [Turning it on](#turning-it-on)
- [AI workspace setup](#ai-workspace-setup)
- [Booking from a sentence](#booking-from-a-sentence)
- [Connecting an assistant (MCP)](#connecting-an-assistant-mcp)
- [Providers](#providers)
- [What is sent and kept](#what-is-sent-and-kept)
- [Limits and counts](#limits-and-counts)
- [Settings](#settings)

## Turning it on

There are three levels, and the most specific wins, field by field:

1. **The server's environment** (`OPEN_SCHEDULER_AI_*`, below), for the engine and the app's whole instance. A value
   set here shows read-only on the instance screen.
2. **The app's Instance → AI screen**, for an instance admin who recently confirmed it's them: the provider, its key,
   the model, the base URL, the endpoints organizations may choose, whether organizations may use the instance's key,
   the daily ceiling, the per-person limits and the features. "Test" makes one small call.
3. **Each organization's Organization → AI screen**, for its admins: "Use the instance's" (offered when the instance
   shares its key), "Use our own key", or "Off"; setup and booking each on or off; private booking types in booking;
   the MCP server's switch; a lower daily ceiling. "Test" makes one small call.

**Whether organizations may use the instance's key** (`OPEN_SCHEDULER_AI_SHARE`, or the instance screen) is `all` or
`none`. Left unset, it follows who may create organizations: shared where only instance admins create them, not shared
where anyone may, so a stranger can't open an organization and spend your key. The change applies at once. Closing
organization creation to instance admins again saves `none` as the choice, since strangers may have opened
organizations meanwhile; choose `all` on the instance screen to share it again. From then on the default is `none` too,
so this holds when the plugin was switched off at that moment, and after the settings are removed. Over the API,
`PUT /api/app/v1/instance/ai` without `share` keeps the saved choice, and `"share": null` gives it up for the default.

**A key goes only where it was set for.** A key from the environment goes to the environment's provider and base
URL alone. A saved key goes to the provider and base URL it was saved with: changing either needs the key again, and a
base URL counts only for an OpenAI-compatible endpoint (Anthropic and OpenAI have their own address).

Stored keys are sealed with the host's secret key (the app's own; the engine's `OPEN_SCHEDULER_SECRET_KEY`) and never
shown again: the screens say "A key is set, ending in …" for a key of 20 characters or more. Without a secret key, the
engine still takes a key from the environment and answers `ai.no_secret_key` to a key sent to it. Rotating the secret
key with `rotate-secrets` (`open-scheduler app rotate-secrets` in the app, `open-scheduler rotate-secrets` for the
engine) re-seals the AI keys too; the app's does so even while the plugin is switched off with
`OPEN_SCHEDULER_DISABLED_PLUGINS`.

## AI workspace setup

Under Advanced → Workspaces, on **New workspace**, an organization's admin chooses **Describe it** (offered when setup
is on), writes what they schedule in a few sentences (at most 4,000 characters), picks the workspace's language and
whether to add a few sample bookings, and presses **Write it**. The AI writes a template, in the same format as a
template file, and a short summary.

- **Checked before it's shown.** Each answer is checked as applying it would check it: the document's shape, `describe`,
  and a dry run as the admin, so it keeps to the rules and to the admin's permissions. An answer that fails is sent back
  to the model with the errors, at most twice. After a third failure the dialog says the AI couldn't write a valid
  template, with the last errors at their places, and the admin may download what it wrote (`ai.setup_failed` when
  something unexpected ends a setup). An answer that names records by `id` or `external_id` is sent back too, so it can
  never match the organization's own records.
- **Reviewed, then made.** A done setup shows the summary, marked as written by AI, what the template makes, its
  parameters and the dry run's warnings. **Create** applies it as any template is applied; nothing is made before.
  **Download** saves the document, to change and upload through "A template file"; **Try again** keeps the
  description.
- **It takes a while.** Each turn is a background job with its own deadline (`OPEN_SCHEDULER_AI_TURN_SECONDS`, 180
  seconds by default). An organization has one setup at a time (another is 409 `ai.setup_busy` until it ends), and at
  most two turns run at once in the whole installation, so email and webhooks go on while many organizations set up; the
  others wait their turn, and no organization's backlog can hold them back. The dialog asks every 2 seconds and shows
  where it is. A hosted model usually answers within a minute; a local model may take minutes a turn. The dialog can be
  closed meanwhile: the setup goes on, and **New workspace** shows it again in the same browser tab, unless the browser
  keeps no data for the page.
- **What the model needs.** The request is about 28,000 characters (our instructions, the format's guide and an
  example template), and a turn may answer up to 32,000 output tokens, thinking included: choose a model that allows
  32,000 output tokens, and for a local model a context window of 64,000 tokens or more (Ollama's default is far
  smaller: raise `num_ctx`). When a turn fails at the provider, the provider's own message (such as its output limit)
  goes to the server's log, never to the screen.
- **A busy database:** while a large import holds a SQLite database, a finished answer waits until it's free, so
  nobody pays for it twice. If that takes longer than about five minutes, the setup ends with `ai.timeout` a few
  minutes later. So does one whose server stopped while the model wrote; **Stop writing** ends either at once.
- **Kept:** a setup, its description and each turn's answer, is its admin's own: nobody else, not even another admin,
  can read it. It's deleted an hour after it ends, or a day after it began; **Stop writing** deletes it at once, and
  removing a person removes their setups.
- **Trying a provider:** `just ai-smoke setup` runs two fixed descriptions against the provider in
  `OPEN_SCHEDULER_AI_*` and prints each answer beside what a good one holds, for a person to judge. It spends the key's
  tokens, and never runs in CI.

## Booking from a sentence

With the feature on (Organization → AI, "Booking from a sentence"), a field to describe a booking shows in three
places:

- **Leave's My leave**, "Describe your leave": "I'm off Dec 23 – Jan 2". Leave's request form opens filled in; an
  employee's draft is always their own leave. See [the Leave guide](products/leave.md#describe-it).
- **Equipment & rooms' Find & book**, "Describe what you need": "the microscope next Monday from 10 to 12". The time
  goes into Find & book's own fields, and the booking dialog opens filled in when the item can be booked then;
  otherwise a sentence says why. See [the Equipment & rooms guide](products/equipment.md#describe-it).
- **A workspace's page under Advanced**, "Describe a booking": "the confocal microscope every Tuesday 9–11 in March".
  The booking form opens filled in.

My leave's form and a workspace's booking form open with a line saying what the AI understood, and Find & book's
dialog with a line for whatever it left out (further items, repeated dates); the form's own check shows conflicts, rules and quota use as it opens, and
nothing is saved until the person saves it. Resource planning has no such field. Hosts call the same route:
`POST /v1/plugins/ai/bookings/propose` with `{workspace_id, text, locale}` (see the guide's recipe).

- **What is sent:** the workspace's name and time zone, today's date, weekday and time there, the language, the booking
  types the person may book (with their granularity, step, tentative and default amount), and the resources they may
  book, at most 200: their own resource first, then the ones whose names share words with the text. Never other
  people's bookings or emails. For someone who may book only for themselves, never another person's row either: of
  a resource type whose rows are people, or with a row linked to someone in the workspace, only their own row goes,
  so a colleague not linked yet isn't named; items (the rest) go as they may book them. The organization's private
  types are left out unless its settings include private types.
- **The person's own resource:** a resource linked to the person is marked as theirs; "I'm off…" books it. Someone with
  no own resource gets the draft without resources, and the form asks for one.
- **Amounts:** only where a resource's amount can be chosen ("6 h/day"); no amount means the type's default, never the
  whole capacity.
- **A question:** when the text is unclear, the AI asks one question with choices; a choice is sent back with the text.
  When the AI's answer can't be a booking the form can show (an id it wasn't given, a date it can't read, a repeat the
  form can't show), the answer is a 422 `ai.booking_unclear` with a `reason` and a sentence in the person's language.
- **Limits:** a text of 1 to 2,000 characters; a request is one call of at most 8,000 output tokens with a 30-second
  deadline, counted under `booking` (20 per person in 10 minutes by default) and in the organization's daily ceiling.
- **A busy database:** while a large import holds a SQLite database, the draft still comes back. Its `check` then has
  one error, `database.busy`, and the form checks the booking again. On PostgreSQL it can be `database.conflict`:
  somebody else was changing the same data at that moment.
- **Smoke:** `just ai-smoke booking` runs ten texts against the three template packs with the provider in the
  environment, and prints each draft or question and its check for a person to judge.

## Connecting an assistant (MCP)

Open Scheduler is an MCP server: an assistant such as Claude Code, Claude Desktop, Cursor or VS Code reads a person's
workspaces, bookings, balances and free time, and proposes bookings and cancellations, **as that person**. It needs no
AI key: the assistant brings its own model. Nothing is booked or cancelled through it: each proposal is kept with a
link, and the person opens it in Open Scheduler and saves it themselves.

1. **An organization admin turns it on:** Organization → AI, **Let members connect their assistants (MCP server)**.
   It's off by default; while it's off, the route answers 403 `ai.mcp_off`.
2. **The person makes an API token** (Account settings → API tokens) in that organization. A **read-only token** reads: the
   assistant sees the eight reading tools, and a proposal answers `ai.mcp_read_only`. A full token may also propose.
   In an organization that requires a second factor, the person needs one for the token to work, unless they can sign in
   only through providers that check one themselves (the self-hosting guide, "Second factor").
3. **The person adds a remote MCP server to their assistant:** the address `https://<your server>/api/v1/plugins/ai/mcp`
   (Streamable HTTP; the engine's is `/v1/plugins/ai/mcp`) and the header `Authorization: Bearer <token>`. For Claude
   Code:

   ```sh
   claude mcp add --transport http open-scheduler https://scheduler.example.com/api/v1/plugins/ai/mcp \
     --header "Authorization: Bearer $OPEN_SCHEDULER_TOKEN"
   ```

4. **A test with `curl`:**

   ```sh
   curl -s https://scheduler.example.com/api/v1/plugins/ai/mcp \
     -H "Authorization: Bearer $OPEN_SCHEDULER_TOKEN" -H 'Content-Type: application/json' \
     -H 'Accept: application/json, text/event-stream' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_workspaces","arguments":{}}}'
   ```

Only API tokens connect: a browser's session is refused with 403 `ai.mcp_bearer_only`, and so the consumer chat apps
that sign in to MCP servers with OAuth **can't connect yet**. The server keeps no session between requests.

**The tools.** Reading: `list_workspaces`, `describe_workspace` (the booking types with their rules as short facts, and
the tree, at most 100 nodes), `find_resources`, `get_schedule` (at most 62 days and 100 bookings), `find_free_time`
(the same as `GET /v1/availability/free`: slots in which all the given resources are free, at most 50),
`my_bookings`, `my_balances` and `approvals_waiting`. Proposing: `propose_booking` (checked as the person, with the
check's conflicts, rules and quota use in the answer) and `propose_cancellation` (one of the person's own active
bookings). Times are local to each workspace, with their offset; a tool takes local times or times with an offset,
and a free slot's `start` and `end` can be proposed as they are, a day type's too (dates alone name its first and last
day).
Every answer says that names and descriptions are written by people: data, not instructions.

**Proposals** are kept for 7 days. The link opens the workspace's page with the booking form filled in, or a dialog to
cancel; saving, cancelling, "Keep it" or the form's Close ends the proposal. "My bookings" lists the open ones with
Open and Discard. An engine without the app gives a link only when `OPEN_SCHEDULER_AI_PROPOSAL_URL` is set; the
proposals are at `GET /v1/plugins/ai/proposals`.

**What the assistant sees** is what the person may see, minus private types' details: a booking of a private type
(sick leave) comes as its label ("Away") with when and on what, whoever asks, the organization's admins included;
other workspaces' bookings come only as the load they put on a row; a quota's numbers that tell of a private type are
left out; and a private type can't be proposed. **Private fields** stay out too, for everyone, the organization's admins
included: a resource comes without the values of its fields marked private, `find_resources` finds nothing by one, and a
booking comes without its fields. **Who receives it:** the person's assistant and the assistant's provider. Turning the
switch on is the organization admin's decision to allow that.

**Limits:** 60 tool calls a minute per person, then a tool error `ai.throttled`; a request body of at most 1 MiB.
While a large import holds a SQLite database, the tools that read go on, and a proposal that waited half a minute is
refused with a tool error `database.busy`. On PostgreSQL, one that met another change of the same data is refused with
`database.conflict`. Each of these errors says in `retry_after` how many seconds to wait.

## Providers

| Provider | Setting | Notes |
|---|---|---|
| Anthropic | `anthropic` | the Messages API; the answer's shape is enforced by the API |
| OpenAI | `openai` | Chat Completions with a strict JSON schema |
| OpenAI-compatible | `openai_compatible` | any endpoint that speaks Chat Completions, such as Ollama, vLLM or OpenRouter, at a base URL; a key only if it needs one |

The software for a provider comes with the package's extras (`open-scheduler-ai[anthropic]`, `[openai]`; the
compatible provider uses the OpenAI one). A provider whose software isn't installed answers `ai.provider_missing`,
naming the command that installs it.

**Outbound requests** go only to the provider's address. A compatible base URL is checked before every connection: an
address on a private network, the machine itself or a cloud's metadata service is refused unless the operator sets
`OPEN_SCHEDULER_AI_PRIVATE_NETWORKS=true` (for an Ollama or vLLM on your own network), and the checked address is the
one used, so a name can't change its answer between the check and the call. `http://` is accepted only to such private
addresses. Redirects are never followed. A proxy from `HTTPS_PROXY` (and `NO_PROXY`) is used for public hosts; the
host is still checked first. The providers' own environment variables (their default keys, extra headers, logging)
are not read.

**Organizations' own endpoints** must be one of the instance's `OPEN_SCHEDULER_AI_ALLOWED_BASE_URLS` (or the list on
the instance screen); a URL taken off the list stops working for them at once.

Anthropic's **server-side fallback** (answering with another model when the chosen one declines) is off unless the
instance admin turns it on, since the answer may then come from a model nobody chose.

## What is sent and kept

- **Setup** sends the admin's description, our instructions, the template format's guide and one example template,
  and the locale. No data from the organization.
- **Booking** sends the person's text, today's date, the workspace's name and time zone, the booking types they may
  book (name, id, granularity, whether it's booked for oneself), the resources they may book (name, id, type; at most
  200), and the names of their own resources. Private booking types are left out unless the organization admin
  includes them, since their names can be health data (sick leave) and the person's text about them goes to the
  provider. Never other people's bookings, never anyone's email.
- **MCP** sends nothing to a model from our side: the person's assistant reads through the tools what the API would
  show them, without private types' details and without private fields, and their assistant's provider receives it.
  The organization admin's
  switch is the decision to allow that.
- **Kept:** a setup's description, turns and result, deleted an hour after it ends; a proposal until it's saved,
  discarded or seven days old; and the counts below. No prompt or answer is kept for counting.
- **The server's log** has one line per call: the feature, how long it took, the tokens and the error code. It's
  never the text and never the key.
- **Prompt injection:** the model's answer is data. It's parsed, checked against a schema, checked by the rules as the
  person, and shown for review. It can't call anything.

## Limits and counts

- **Per person:** at most 20 booking requests and 5 setups in 10 minutes (an admin's "Test", and a model list, each
  count as a setup does), then 429 `ai.throttled` until the next window. The instance admin can change both numbers.
  An assistant makes at most 60 tool calls a minute.
- **Per organization:** one setup queued or running at a time; another is 409 `ai.setup_busy` until it ends.
- **Per organization and day, on the instance's key:** a token ceiling, 2,000,000 tokens by default. The instance admin
  sets it; an organization admin may lower it for their organization. Past it, 429 `ai.ceiling` until midnight UTC. It
  counts what the provider reports, and a request already running finishes. **On the organization's own key** the
  instance's ceiling never applies: only a ceiling the organization's admin sets, if any, counting that key's tokens.
- **Input:** a booking text of at most 2,000 characters, a setup description of at most 4,000.
- **Output:** at most 8,000 tokens for booking and 32,000 for each setup turn, thinking included.
- **Counts:** every call adds to its organization's count for the day and feature: requests, tokens sent, tokens
  received and errors. A failed call counts too. The organization's screen shows this month and the last, on either
  key; the instance screen shows the sums per organization on the instance's key, never what ran on an
  organization's own key.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `OPEN_SCHEDULER_AI_PROVIDER` | none | `anthropic`, `openai` or `openai_compatible` |
| `OPEN_SCHEDULER_AI_API_KEY` | none | the key; or `OPEN_SCHEDULER_AI_API_KEY_FILE`, a file holding it (a Docker or Kubernetes secret) |
| `OPEN_SCHEDULER_AI_MODEL` | none | the model's id, such as `claude-opus-5-5` or `gpt-5.2` |
| `OPEN_SCHEDULER_AI_BASE_URL` | none | for `openai_compatible`: the endpoint, such as `http://ollama:11434/v1` |
| `OPEN_SCHEDULER_AI_PRIVATE_NETWORKS` | `false` | `true` lets compatible base URLs reach private addresses |
| `OPEN_SCHEDULER_AI_ALLOWED_BASE_URLS` | none | compatible base URLs organizations may choose, comma-separated |
| `OPEN_SCHEDULER_AI_FEATURES` | `setup,booking,mcp` | the features on; leave any out. Empty is unset, so every feature is on: `,` turns them all off |
| `OPEN_SCHEDULER_AI_SHARE` | follows who creates organizations | `all` or `none`: whether organizations may use the instance's key |
| `OPEN_SCHEDULER_AI_PROPOSAL_URL` | none | the engine's link for an assistant's proposal, with `{organization}`, `{workspace}` and `{id}` |
| `OPEN_SCHEDULER_AI_TURN_SECONDS` | `180` | how long one setup turn may take, 30 to 270 seconds |

A misspelt `OPEN_SCHEDULER_AI_*` name stops the server with a sentence naming it, since a misspelt feature list would
leave a feature on. Kubernetes' service links (`OPEN_SCHEDULER_AI_SERVICE_HOST`, `…_PORT`, for a Service named
`open-scheduler-ai`) are ignored.
