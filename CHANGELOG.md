# Changelog

All notable changes to Open Scheduler are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html); before 1.0, a minor version may change APIs. The Python
packages, the npm packages, the container images and the Helm chart share one version.

## [Unreleased]

### Added

- **Gantt plans, a fourth product.** Plans of tasks and groups with links, milestones, deadlines, progress and the
  critical path, in days or in times of day, planned forward from a start or back from an end. The server calculates the
  dates and says why each task is where it is. Add it under Products; its guide is
  [Gantt plans](docs/products/gantt.md). Products migrations 0007 and 0008.
  - Each plan has a Chart, a List and a History. Everyone who has it open sees each change as it happens, and undo and
    redo take back your own changes. A plan is open to everyone in the organization or only to those it lists.
  - A plan can have fields of its own, with totals for groups and the whole plan, its own statuses, and its own words for
    a task, a group and a milestone.
  - Filter, sort, group and color a plan, choose its columns, and save all of that as a view for yourself or for
    everybody.
  - Start a plan from a template: a client project, a construction job, an event or a product launch, or one that you
    saved from a plan of your own. Copy whole plans, and duplicate groups within one.
  - Copy and paste tasks within a plan, between plans, and from and to a spreadsheet. What can't be read is listed before
    anything is saved.
  - Mark periods such as a trade fair behind the bars, and park tasks to see what the plan is like without them.
- **`<os-gantt>`**, a new element in `@open-scheduler/elements/gantt`, with `<Gantt>` in `@open-scheduler/react/gantt`.
  It shows the tasks, links and marked periods it is given, with columns of your own, and reports what the user does, also
  where they ask for a row's menu. It loads nothing and calculates no dates. It needs `@bryntum/gantt-community`, an
  optional peer dependency.
- A plugin can add events of its own to the log: it declares them with the new hook `event_kinds()`, with who may hear
  of each, and its writes add them with `session.announce()`. They reach `GET /v1/events`, a workspace's live stream (as
  the new op `plugin`, which `subscribe()` of `@open-scheduler/core` hands to `onPlugin`), webhooks and other plugins'
  handlers; `GET /v1/event-types` lists them. **A webhook or a handler for `*` gets them too**, those a plugin marks as
  private only with `include_private`. An older `@open-scheduler/core` skips the new op.
- `SchedulerSession.field_types`, a read-only view of the active plugins' field types by name, so that a plugin can have
  custom fields on its own records and check them as the library does.

### Changed

- The email and the notice that a request was approved at one stage say who it waits for now: "Waiting for: HR".
- HR's own leave that waits for approval is sent with "Request leave", not "Record leave".
- "Products" asks where the company is before a product is added: its days follow the company's time zone.
- The messages of the elements, such as why a change was refused, are seen even while the page hides an element with
  `visibility: hidden`. With `display: none` they aren't, as before.

### Fixed

- After a first project made from a new allocation, the keyboard goes on in the allocation's form.
- A form refused for a missing value it doesn't show names that value, instead of only saying that
  something is missing.
- The page of a person whose account is disabled no longer says that their Email isn't the account's.
- A location's default allowance follows the leave year at that location, not at UTC: one changed around New Year no
  longer applies a year early or late, and a person added then has this year's days.
- A person anonymized through the API is former staff from that day at the first location, not from UTC's.
- In a recent test build of WebKit, the engine of Safari, a resource's name of two lines lost its last syllable where
  it fits: "Personal-abtei…" for "Personal-abteilung".

## [0.2.0] - 2026-12-31

The app has a new look, in light and dark, on a desktop and on a phone. The pages do what they did, at the same
addresses, and are easier to read and to use. The settings stay as they are when you update from 0.1.1. The database
gets a few new columns and tables, which the app adds as it starts; 0.1.1 refuses the database afterwards, so back it up
before you update. In a page of your own, the elements look as before, unless you set their new CSS properties. They
work a little differently there too: see Changed and Fixed.

Two things need a change on your side, both at the end of Changed: a plugin of your own has to say that it supports 0.2,
or the server doesn't start, and an integration that sets what a leave type counts against sends another request.

### Added

- **A switch between light and dark**: Light, Dark or Auto, at the top right of every page, the sign-in page too; on a
  phone, once signed in, it's in the menu under your initials. Auto, the default, follows your system, and the browser
  remembers your choice.
- **The sidebar can be collapsed.** The button at its top leaves only the icons, which gives a timeline or a calendar
  more room; each icon shows its name when you point at it. A workspace shows its initials instead, or two letters that
  tell it from another one with the same initials, and the icon after them opens the list of the workspaces. The same
  button expands it again. The browser remembers your choice.
- **Equipment & rooms: Rooms has a timeline.** "Timeline" beside "Calendar" shows all meeting rooms under each other, by
  day or week, so it's easy to see which is free; drawing on a room's row books it. It opens in a day. A week has days
  wide enough to see an hour and to point at it, and scrolls to those that don't fit; a booking's tooltip says whom it
  is for, to those who may see that. The browser remembers which of the two you used last.
- **Equipment & rooms has "All bookings"**: the desk sees every item on one timeline, by day, week or month, under the
  catalogue's sites and groups. A category and a search narrow it, and the address keeps both; drawing on a row books
  the item, for others too, and a click on a booking opens it. In the month, a time drawn over days runs from opening to
  closing. Items that are no longer offered stay as long as they have bookings, and say so, as rooms do on Rooms'
  timeline: nothing new can be drawn or dropped on them, and what is booked can be moved away. The calendar feeds offer
  All bookings as well, at first with everyone's bookings.
- **"Export CSV" on All bookings and on Rooms** saves the bookings shown. In the API, `POST /v1/plugins/csv/bookings`
  takes up to 10,000 resources, whose ids are too long for an address.
- **The calendar shows when a room or a person is closed.** With one picked, its day and week shade the hours it isn't
  open, a holiday and a blocked period with their names, as the timeline does behind a row; the month marks the days it's
  closed or blocked all day. Rooms has it for the room it shows. The weekend is no longer gray for a room that is open.
- **Equipment & rooms has "Subscribe"**: on Rooms for a calendar feed of the room it shows or, on the timeline, of all
  its rooms; on My bookings for one of your own bookings and loans. The product's pages offered no feed.
- **A settings panel of a plugin can follow its page**: a host that changes what a panel shows gives `onReload` in the
  panel's context, and calls what the panel hands it. The list of calendar feeds does. Without it, nothing changes.
- **A calendar feed can be for you only.** "Only my bookings" now leaves out what you entered for others. If you may
  book for others, "Also bookings I entered for others" brings those in too. Feeds made before stay as they are, and
  your list of feeds says which of the two each one has. In the API it's `for_me` of `/v1/plugins/ics/feeds`, off
  unless you send it; the `ics` plugin's migration 0002 adds its column. In a page of your own, update the server before
  the npm packages: their "Subscribe" sends it, and 0.1.1's server refuses it.
- **Equipment & rooms: Find & book has a search** by a part of an item's name or place, also in the API: `q` of
  `GET /equipment/find`.
- **Equipment & rooms: booking links.** People without an account book an item or a room, or ask for it, from a link
  or a QR code. They confirm by email, and see or cancel the booking on a page of their own, where they can also delete
  their data; for another time they ask again. Without an email server every such booking needs approval. Settings →
  "Booking links" lists every link and says why one doesn't work: it's off, it has ended, its category is archived, or
  the item needs a qualification. Products migration 0006.
- **Equipment & rooms: move over from Snipe-IT.** "Import a CSV file" in the Catalogue takes Snipe-IT's own export of its
  assets as it is, sorts them into categories and places, and leaves out archived ones and everything about people.
- **Equipment & rooms: a CSV file can hold items of several categories**; categories and places that are missing are
  added on the way. In the API it's `POST /equipment/import`.
- **Leave: a leave type can have an allowance of its own**, such as five days a year for Training. Choose it under
  "Counts against" in Settings → Leave types, which says what the change does to leave already booked before you save
  it. In the API, `PUT /leave/year` sets the leave year of all allowances.
- **Quotas can be shared by a group**: a booking counts in every chosen group its person is in, and is refused, naming
  the group, as soon as one of them is full. Advanced > Quotas has it as "Each group"; in Equipment, a category can have
  limits per group beside the one per person. A person counts in the groups last known, so in service mode someone who
  hasn't signed in for a day still does; a host can answer that with the optional hook `last_known_groups`. Deleting a
  group says what its quotas lose. The engine's migration 0027 adds what it needs.
- **Leave can be changed**: "Change" on My leave and on the leave's page opens the request form with the leave in it,
  and so does a click on it in the Team calendar, also once it has started. The form says when a change sends it back
  for approval. Approved leave that isn't yours to change says whom to ask.
- **A booking of an item or a room can be changed**: "Change" on My bookings, also of a loan that is out, and on the
  booking's page, or a click or tap on your own booking on Rooms, opens Equipment's own form with its day, times, note
  and how many. Of a loan that is out, only when it's due back can change.
- **A room or an item can be booked every day, weekday, week, two weeks or month.** The form says how many times that is
  and which of them aren't free, books the others and says which were left out. On My bookings such a booking says
  "Repeats", and "Cancel booking" asks whether to cancel only this one or all that are still to come.
- **Members shows who administers the organization**, with "Make an organization admin" and "Take administration away".
  Giving someone a role says what it allows, and what it doesn't.
- **"Report sick" on My leave** opens the form with sick leave for today, or for your next working day.
- **The Team calendar says who is off next week**, with the days, under who is off today.
- **Resource planning: "New allocation"**, on the Schedule and on a project's page, plans someone without drawing. One
  click or tap on an allocation opens it, to change or remove it; on an open role's, it leads to swapping a person in.
- **Resource planning: a new client can be added while making a project**, and Reports offer the next month and the next
  quarter.
- **Resource planning: My schedule goes on and back by two weeks**, says what comes next when nothing is planned, and
  has "Subscribe".
- **The elements' look can follow your page's**: optional CSS properties on an element's tag set its corners, the
  height, lines and ground of its controls, its accent and the text on its primary buttons, the ground and the height of
  its rows, the names over the form's fields, and its bars' corners, tint and edge, another workspace's too
  (`--os-radius`, `--os-control-height`, `--os-control-border`, `--os-button-border`, `--os-field`, `--os-ground`,
  `--os-accent`, `--os-accent-text`, `--os-label-size`, `--os-label-weight`, `--os-row-height`, `--os-bar-radius`,
  `--os-bar-tint`, `--os-bar-tint-hover`, `--os-bar-edge` and `--os-other-tint`). Five more change how a part works: a
  bar's name that stays in view when the bar's start is scrolled away (`--os-bar-name-position`), a wider reach for the
  pointer around a bar of a few pixels (`--os-bar-reach`), wider days in the timeline's week and month
  (`--os-day-width`), off-time drawn in whole days in a month and a year (`--os-day-step`), and a booking form without
  its title (`--os-form-head`). A page that sets none sees no change. The table is in the guide, under
  [Themes](docs/getting-started.md#themes).
- **`os-live-change`**: `<os-timeline>`, `<os-list>` and `<os-calendar>` say when a change has arrived on their
  stream, so a page that shows more beside them reads again without a stream of its own.
- **`os-open-booking` and `os-booking-click`**: the elements say when somebody opens a booking, so a page can show a
  form of its own instead, and `<os-timeline>` and `<os-calendar>` also when one is clicked once. `openBooking(id)`
  opens the element's own form.
- **`<os-timeline>` can show some of a workspace's resources**: its `resources` attribute, and `<Timeline>`'s prop, name
  the rows to show. The reader's own filter works among them, offers only what they have, and doesn't count it.
- **`open-resources` and `os-open-resource`**: `<os-timeline>` can tell your page that a resource's name was pressed, so
  the page shows what it is. `<Timeline>` has `openResources` and `onOpenResource`.
- **`confirm-moves` and `deletable` on `<os-timeline>` and `<os-calendar>`**: a question before a booking moves, and no
  "Delete" in its menu. `os-move-booking` (React `onMoveBooking`) comes before that question and before a dragged or
  resized booking is saved: `preventDefault()` refuses it. A plugin's `resourceNote` says a few words under a resource's
  name and in its tooltip, and `preventDefault()` on `os-booking-rejected` and `os-error` lets your page say a refusal
  itself.
- **`os-loaded`** (React: `onLoaded`): a timeline, calendar, list or balances tell your page that they have read what
  they show, so that a message about a failed read can go. **`resources-if-booked`** (React: `resourcesIfBooked`) on
  `<os-timeline>` names rows that show only while something is booked in them.
- `@open-scheduler/core` exports `usedWithoutRequested(balance)`: what of a quota is used, without what is only
  requested.

- **For plugins: guests and `VisitorHost`** (experimental). A plugin books for people the host has no account for; a
  host that takes visitors answers the new hooks.
- **For plugins: `session.nodes.hold(workspace_ids)`** holds trees at the start of a write that changes them later. And
  a job's kind may change its payload without changing what is stored for its next attempt.
- **Library: many rows at once.** `create_many` and `update_many` for resources and for calendars, `create_many` and
  `move_many` for a tree's nodes, and `create_many` for quota allowances write many rows with a few queries;
  `calendars.of_external_ids` reads many. `quotas.hold_counting(exclusive=False)`, for a write that only changes
  bookings, lets others change theirs meanwhile, and `import_resources` takes `before`, called once before it writes.

### Changed

- **Every page of the app is built anew**, with MUI's MIT-licensed components in a calm theme of our own: the three
  products, People and Locations, approvals and bookings, sign-in and the first setup, your settings, and the
  administration of an organization and of the instance. The typeface is Inter, served by the app itself. The libraries
  for your own product stay free of MUI.
- **For everyone, the header stays in view** and holds the organization, the product, approvals, notifications and your
  own menu; the entries of the side menu and of the phone's bar have icons, and that bar no longer jumps while a page
  loads. The products' pages use the whole window, and "Getting started" is one line over them.
- **The timelines and calendars have the window.** On Rooms, the Team calendar, the Schedule and every workspace, the
  title, what narrows the plan, who is off and the buttons share one line, and the plan reaches to the window's end
  whatever stands above it: on a laptop, Rooms shows about a quarter more, the Schedule about an eighth. "Off today" and
  "Off next week" stand beside each other; where the line has no room for everyone, each is a button that says how many
  and who, and opens a list with their leave.
- **A timeline's own controls take one row**, also on a laptop and in German, where they took two. What the row has no
  room for is in a "⋯" menu at its end: first "Export CSV" and "Subscribe", then "Expand all" and "Collapse all", then
  "Utilization". That holds for `<os-timeline>` in a page of your own, and for its plugins' buttons, too; `<os-calendar>`
  and `<os-list>` fold their plugins' buttons the same way. Then the words "Group by" go too, for the eye alone, and a
  long grouping is cut short; below about 700 px the rest may still take more rows. On a phone 360 px wide or
  more, a calendar's and a list's controls take one or two rows, where they took up to four; on a small phone a third
  while something is picked or filtered. What "Filter" and "Resources" open stays on the screen.
- **On a phone, Today, Back and Forward and the period stand over the timeline**, beside the "⋯" menu that holds the
  rest. They were in the menu too, so another week took two taps, and the period shown wasn't written anywhere. That
  holds for any `<os-timeline>` under 600 px wide.
- **A project's page has the project's name as its title**, with "Edit" and "New allocation" beside it, and so have
  Equipment & rooms' import, QR codes, and the rules and opening hours of a category or an item. They had the name of
  the page they belong to over their own.
- **Adding and editing opens a dialog over the list**, in the whole app, instead of another page: items, categories and
  sites, people and locations, leave types and allowances, projects, clients and open roles, groups, roles, invitations
  and webhooks, sign-in providers, and everything under Advanced. The list stays where it was, says what was done and
  goes to what you saved. The addresses are the same as before. Imports and QR codes are still pages.
- **"New workspace" is such a dialog too**, with what it starts from beside the fields that go with it. While the AI
  writes a template ("Describe it"), the dialog can be closed: the AI goes on, and "New workspace" shows what it wrote.
  The button that ends the writing is now called "Stop writing".
- **A booking's details open in a dialog over the list, calendar or timeline they were pressed in**, with its history
  and its buttons: change, cancel, approve, check out. Closing it, or Back, leaves the page where it was, and the page
  shows what was changed. Links in emails still open the booking's own page. A repeating booking offers "Approve" and
  "Decline" only while one of its dates still waits, and the lines of a note stay apart.
- **The name of an item, a room or a person opens its details in a dialog too**: in a booking's details, on Approvals,
  in the first column of every timeline, and in Equipment & rooms on Find & book, at the desk and in Reports. Its QR
  code still opens a page.
- **"Book" in those details opens a form over them**, not another page: an item's or a room's own, a person's
  "Record leave" or "Request leave" for Leave and "New allocation" for Resource planning, and for any other resource
  its workspace's. For a person of Resource planning, that page had said there was nothing to book.
- **What you entered in a dialog isn't lost by accident**: closing it asks first, and so does the browser's Back. That
  holds for the forms that request leave, plan someone and book a room or an item too. The buttons stay in view while a
  long form scrolls.
- **A report keeps its period and its filters** when the page is reloaded, on the way back from a person or an item, and
  in a bookmark or a link you send. That holds for the reports of Leave, Equipment & rooms and Resource planning.
- **Some things take fewer steps**: several people are added to a group at once, and several resources to a workspace's
  tree. A category can be added while you add an item, and an item's last day is in its form. A booking type's budget
  and a calendar's working hours open from their rows. The pages of a quota and of a webhook say what it is set to.
- **Forms are quicker to fill in.** With a mouse: a calendar, a list of times, and days typed in the order the person's
  language and region have; on a phone, the system's own pickers. A day that is half typed or doesn't exist is refused
  at its field, which says how to write it. Dialogs fill a phone's screen and have a button that closes them; elsewhere
  what comes into an open one, such as what the rules say, moves nothing above it.
- **For employees, My leave says more at a glance**: a card for each allowance, with what is taken, planned and
  waiting, your next time off, and days that make a long weekend; under them, what is coming up and who is off today.
  The cards follow changes as they happen. In the request form, half days are buttons, and a box says how many working
  days it is and what is left.
- **For borrowers, Find & book shows each item on a card with its picture.** While you pick another time or amount, the
  booking dialog no longer goes on saying it's free.
- **An item's page, which its QR code opens, says what the item is**: its picture or its category's icon, its category,
  its place, how many there are, and its description and details, with "Book" in view on a phone. Any other resource's
  page says its type under its name, and has its description too.
- **With nobody in People yet, Leave's Team calendar and Resource planning's Schedule say what will be there**, and lead
  to adding or importing people. They showed an empty grid.
- **Who looks after People, and isn't in it yet, adds themselves in one step**: My leave, the Team calendar and My
  schedule offer "Add yourself", with the name and email filled in; the account is linked by itself. When it already
  belongs to something else, the page says to what. "Getting started" goes for good once everything on it is done.
- **Adding a product asks its questions in a dialog** that can be left without adding it.
- **Lists are much shorter on a phone**: a card begins with the row's name, short values share a line, and what is
  empty takes no room.
- **A year in the timeline scrolls on**, into the next year and back into the one before, as a week and a month do. It
  still opens with its twelve months fitted to the width.
- **Lists and tables use the width of a wide window.** Bookings, items and people's details stand beside each other
  where there is room, so a line's buttons stay near its name; the Catalogue shows its items beside its categories, and
  a workspace's settings stand in columns. On a phone they are as they were.
- **A request under Approvals is a low card over the page's width**: whom it waits for, its facts, and Approve and
  Decline at the right edge, in the same place in every card, so you can go down the list with the mouse.
- **Settings and long forms use the width of a wide window**: the settings of all three products, and the forms of
  calendars, resource types and booking types, stand in columns there. Public holidays take less room.
- **Opening hours and working weeks show a day in one line**, on a phone in two; opening hours call a day without hours
  "Closed", not "Day off". A custom field's definition, as a category's, takes much less room: one line or two, with
  description and key folded away, and the key says what it is for. The field for a color shows a small swatch with its
  value.
- **A booking's page is titled by what is booked** ("Camera X1"), with the kind of booking under it. The way back to a
  list looks the same everywhere and names the page it leads to. "My bookings" in your own menu names what is booked
  too.
- **A stand-in is picked by name.** "Stand-ins while I'm away" offers the colleagues with an account whom you can see;
  anyone else is still named by their email. Approvals leads there. The app's English says "stand-in" for it now, not
  "substitute"; the API's names stay.
- **Equipment & rooms says what was done and where things belong**: Today at the desk names what was just returned or
  checked out, a return's note about a problem can be used for the item too, My bookings says where a loan out belongs,
  and a loan that is back is "Returned", with nothing to cancel. A category with items says so before you delete it.
- **Calendar feeds, in your settings, say what a feed is for, and make one**: a button for each calendar you see asks for
  its name and what it shows in a dialog over the list, as "Subscribe" on that calendar's page does, and the new feed is
  in the list. A feed that has only certain rooms or people names them.
- **Messages say a time as people do**: "Microscope is already booked (Jan 18, 2027, 12:15 – 1:30 PM)", and whole days
  without a time, the last one included ("Jan 18 – 20, 2027"). They read "from Jan 18, 2027 12:00 AM to Jan 21, 2027
  12:00 AM". A message of your own that names `{start}` or `{end}` with a start and an end may use `{when}` too.
- **Some texts are plainer**, mostly in the reports. That renames a few columns in the CSV files the app's reports
  export. In Leave's, "Counts as" is "Type of allowance", in German "Art des Anspruchs" (was "Zählt als"). In Equipment
  & rooms', "Booked unit hours" is "Booked hours (all units)", in German "Gebuchte Stunden (alle Stücke)" (was
  "Gebuchte Einheitenstunden"). In Resource planning's, in English only, "Of it tentative (%)" is "Of which tentative
  (%)", and "Of it tentative (h)" is "Of which tentative (h)".
- **In the list view, a status or a type that is too long for its column ends in "…"** and is there to read when you
  point at it: whom a request waits for was cut off in the middle of a word.
- **The lists of the administration keep their words whole and their buttons in view** on a laptop: Members broke
  "password" in the middle, and "Withdraw" was cut off. Every row of the instance's Users has an "Actions" menu. At
  1024 px, a row's buttons stand beside its name, not under it, so more rows are in view, and a workspace's tabs take
  two rows in German, not three. Leave's report and the search of Find & book fit into a small laptop's window too.
  On a phone, the table under Notifications breaks no short German word in two.
- **A workspace's calendar that starts with a month or a day shows it at once.** It opened with a week, which slid away.
- **A timeline without rows says why**, and offers to clear a filter that hides everything. It showed Bryntum's "No
  records to display", also while it loaded.
- **For those who run a product or the organization**, a row or an entry with more than two actions has them in one
  "Actions" menu, as in the Catalogue, where a category's CSV files are there too. The import in People shows the code
  of a refused row's reason that the app has no words for.
- **"Book" on Rooms and in an item's details starts with the first hour that is free** and within its opening hours, not
  with the next hour of the night or one that is booked already.
- **Notification settings are saved as soon as a box is pressed**; there is no "Save" to forget.
- **Leave's request form names the days you are planned on projects**, or already have leave, instead of hours. "How
  this comes about", on My leave, leads to where your allowance is explained.
- **Company days off are easier to find**: Leave's Settings say where to enter one, and a location's form calls them
  "Company days off and special hours".
- **Calendar feeds of your own only**, from My bookings and My schedule, have "Show details" ticked at first, and come
  with where to paste the address.
- **Webhooks say how they're doing**: the list has each one's last delivery, and "Send a ping" waits for the ping and
  says whether it was delivered. Of the events to choose from, bookings and series come first.
- **Locations name their public holidays** ("Public holidays: Germany, Bayern") instead of a region's code. A new
  location's time zone follows its country, where that has only one, until you choose it.
- **An invitation left out for want of an email address** leads to the person's page, where you can add it.
- **Accounts and People say how they belong together**: after "Unlink", a person's page says that the account can still
  sign in, and leads an organization admin to Members; a group's page says that only people with an account can be in a
  group, and leads to where you invite the others.
- **Plugins, in the organization's administration, says which ways notices go out**, and that another one, such as a
  chat, needs a plugin.
- **The timeline and the calendar match the app's new look**, and are clearer in the dark, where bars were dim: more of
  a type's color in its bars, and an edge at their start. A short booking in a week is drawn in full color and easy to
  point at, a long one keeps its name in view as you scroll, and a month's weekends are whole days.
- **The edges of fields, checkboxes and switches are easier to see**, in light and dark: at least 3:1 against what they
  stand on.
- The app's menus, sheets and dialogs don't slide or fade for a person whose system asks for less motion.
- What the app prints is dark on white, also while the page is dark.
- **The app's first page loads faster**: its scripts take about 355 KB compressed, texts included; in 0.1.1 they took
  about 420 KB. Only the texts of the person's language are loaded, and each area's pages when they are needed: the
  products', the account's settings, those of admins, and People.
- A booking form that `<os-timeline>`, `<os-list>` or `<os-calendar>` opens takes the colors your page set on that
  view (`--os-background`, `--os-surface`, `--os-text`, `--os-line` and the others), and its light or dark. It showed
  the defaults.
- `<os-timeline>`: `os-view-change`'s `date` is the first day on screen, which in a week or a month wider than the
  element may now be later than the period's first day, after Today and as it opens too. `start` and `end` are the whole
  period, as before: a page that asks whether a day is in it compares with those.
- **Leave's API: what a leave type counts against is an allowance now, not yes or no.** An integration that sent
  `counts` has to change:
  - `PUT /leave/types/{id}/counts` is gone (404). Send `PUT /leave/types/{id}/allowance`: `{"quota_id": "<id>"}` for
    `{"counts": true}`, and `{}` for `{"counts": false}`. The ID is the vacation allowance's, the quota with the
    external ID `products.leave.vacation_days`.
  - `POST /leave/types` refuses `counts` (422), also when it's false. Send `"allowance": {"quota_id": "<id>"}` for true,
    and leave it out for false.
  - A change counts the leave from this leave year on, where 0.1.1 counted earlier years again too. It answers what it
    did instead of the leave type, and needs `booking.view_private` when that tells about private leave.
  - `products.leave_quota_gone` is no longer answered: without the vacation allowance, its ID is a 404.
- **Users, members and the search for people are ordered by name**, in the app and in the API, not by when each was
  added. A page's cursor from before the update starts the list again.
- **Lists by name put "Ömer" beside "Omar"**, not after "Zoe": users, members, groups, people, and Resource planning's
  projects, clients and open roles, the CSV files, and the names in a notice. On PostgreSQL its own collation still
  orders users and members.
- **The imports of people and of items take the same steps in the same words.**
- **A stop during a migration, or with jobs still running, says so in one line** and ends the server with exit code 1,
  not with a traceback. No migration is left half applied. A request that still runs after its 30 seconds, such as one
  that waits for a database that no longer answers, no longer keeps the server from ending. A second Ctrl+C while
  requests run ends it at once, and the log says how many were cut off, without tracebacks.
- **`open-scheduler --help`, `--version`, each command's help and its usage errors answer at once.** With the app
  installed they loaded all of it first, which took one to two seconds. For developers: `import open_scheduler_app`
  loads its parts when they're asked for, and `CliCommands.add` takes `load`, a function that imports what a command
  needs, called right before it runs, while Ctrl+C still ends the process at once.
- **Importing people is about seven times as fast**, and moving 500 items to other places takes under a second
  instead of about twenty. While a file of new people is imported, leave requests go through. Moving many rows of a
  tree in one import makes one event per row that moved.
- **For plugins: raise `OPEN_SCHEDULER_REQUIRES`.** A plugin that allows only versions below 0.2, as the guide's
  examples did, stops the server from starting, with a line that names the plugin. Set `">=0.2,<0.3"`, then try the
  plugin with 0.2.0.

### Fixed

- The app no longer shows internal names (`products.leave.page.home`) for a moment while a page loads, nor when the
  plugins' texts can't be read: it says so then, with "Try again", and so does a page that comes with a plugin.
- Leave that starts or ends at midday says so in words ("Feb 8 – 10, 2027, to midday") on My bookings, under Approvals
  and in every booking's and person's details, not as "12:00 AM" to "12:00 PM" of the reader's own zone.
- A person's details, and the timeline's tooltip over a name, show the name of a manager, not an id; the details name the
  location too, and a workspace's list what a booking's field refers to. What has no name to show is left out.
- **Behind a proxy that keeps its connections for up to two minutes, as Caddy does, a request no longer fails now and
  then with 502.** The server hung up a quiet connection after 5 seconds, and the proxy could send the next request just
  then. It now keeps one for a little over two minutes.
- **The timeline's week and month show today** where they're wider than the screen. A month always opened on its 1st, so
  late in a month today was off screen, and Today didn't bring it back; on a phone that was so for most of a week too.
  They now open far enough on for today, or the day in the address, and the week after it to be on screen, and keep
  them there as the element's width changes, until you scroll; on a phone, most of what is on screen is still to come.
  Back and Forward open on the period's first day, as before.
- **Filter and Resources open while the page still loads.** Pressed that early, their panel closed again by itself, or
  stayed without its lists. It now stays open and gets its lists as they come, with what you typed. Typing in it then no
  longer loses the booking types the page had picked.
- **A timeline made much wider keeps its days.** A month or a week opened in a phone-wide window that was then made as
  wide as a screen, at once, by dragging it or while the timeline was hidden, went to another month and stayed there.
- **The scrollbar under a timeline is always there and can be dragged.** On a Mac that hides scrollbars, as with a
  trackpad, it vanished 1.5 seconds after scrolling, and after a mouse was plugged in it showed but couldn't be pressed.
  Firefox still hides it there until you scroll, as the system asks.
- **A year wider than its element opens on January 1.** After another view it opened days or months into the year.
- **The timeline's header names a month or a week where it begins.** The name stood in the middle of it, so the next
  month's was out of sight while its first days were on screen. A week is named in the page's language, "KW 1 · Jan.
  2027" in German; it said "w.01 Dez 2027" there.
- **A timeline's week or month stays where it is when its width changes**, in a workspace that has a type booked by the
  minute, as Equipment & rooms does. A single day filled the screen, months away from the one asked for, and Today
  didn't bring the width back.
- Another view picked in the toolbar opens for the day the one before was opened for, until you scroll: Week, picked in
  a month opened late in it, went to the month's first week.
- **A day opens on the hour that matters** where it's wider than the screen, as on a phone, which showed only the
  night: on now for today, else on the first opening or working hour of the rows, else on 8:00. It keeps to it as the
  element's width changes, until you scroll.
- **A new booking starts with a type that you can book there**, where there is one: the first type that takes the
  resource and whose rules accept the person. In Equipment & rooms it started with "Maintenance", which only the desk
  plans, and a refusal. A type that the page names stays; without one, the form asks the server which types fit before
  it shows. The app's dialog no longer says "New booking" twice.
- **Leave entered for a person without an account is no longer "for" whoever entered it.** Approvals said "Vacation for
  Alice Example", who had only typed it in for Felix Wagner, the list named Alice under "For", and a quota for each user
  counted it as hers. In the API, a booking or a series without `booked_for` on such a person (a resource of a type that
  says `people`, without a `user_id`) is now for nobody (`null`). Bookings made before stay as they are.
- **The calendar says whose a booking is**: "Anna Schmidt: Vacation", in its tooltip too, unless only one person or item
  is picked. It said "Vacation" for everyone. Its text for screen readers now starts with what the entry says.
- Another workspace's booking of whole days reads as days in a tooltip: "Dec 1 – 28", not from midnight to midnight.
- **A workspace's calendar keeps whose bookings it shows** when the page is read again, when you come back from the list
  or the timeline, and in a link you copy: the address names them. It showed everyone's again.
- **The calendar's agenda writes days and times as your language does**: "3:00 – 4:30 PM" and "Until Dec 28" in English,
  where it said "15:00 - 16:30" and "Ends 28 Dec" to everyone, and "Morning" or "Afternoon" for half a day.
- **A list uses a wide page.** Its columns share the width, so that a status such as "Requested · Waiting for: Manager
  (1 of 2)" is there in full; it was cut off beside an empty half of a page.
- **The main button of every page is the last one beside its name**, at the right end where there's room: "Give a
  qualification" was below the text, "New allocation" on Planning's Schedule and "Add a person" on People came first.
- **"Group by" in a workspace's settings is a choice by name**: the workspace's tree, each field with choices, or none, as
  on the timeline. It wanted the field's key typed in.
- **The sidebar stays on the account's settings and the installation's**, on a phone the bar at the bottom: it went away
  on Profile and came back on Notifications, in the same menu.
- **A workspace's settings are headed "Settings"**, as its other sections are by theirs: the workspace's name stood there
  twice, one above the other. A new workspace says there that it was created,
  and the sidebar lists it at once, as it follows a new name and a deletion; it kept the old list until a reload.
- **Equipment & rooms: Qualifications says what they are for** while nobody has one, with the button for the first one
  instead of three search fields over two empty lists; and it says so when there are only ended ones.
- **People stays as you narrowed it when you come back from a person**: the search, the team, the job role, the location
  and former staff. The filters are in the address, so a link has them; a name searched for isn't. A person's page has
  "Back to People", as a group's and a project's lead back, and so do the import and "Teams, job roles and skills".
- **Giving or taking a role shows in the sidebar at once**, as do a role's permissions and a group's members: the
  workspaces you may see now, and "Approvals".
- **The instance's page for AI says "Automatic" where the server decides who may use its key**, and how it's shared now
  only while nothing else is chosen: with another choice saved, that told nothing about the automatic one. The text was
  cut off before its end.
- **The organization's page for AI says why it's off** when the instance has no provider set up, and leads whoever runs
  the instance to its settings; "Test" is there only when there's something to test.
- **The page of plugins says what each is for**, and calls it and its permissions by name, as the roles do. It listed
  codes: "csv", "products.people_manage". A plugin brings its name and its sentence among its texts.
- **A role's product permissions say what they allow**, as the others do: "Search the directory" and "Manage people" had
  only their names.
- **Locations shows no arrows for the order while there is only one location.**
- **Equipment & rooms: Reports leads on when last month has nothing**, as in a new catalogue: "Show this month".
- **The inbox leads to its settings**: "Notification settings" beside its name, also when it's empty.
- **The notification settings are in groups**: to approve, bookings, repeating bookings, reminders, each in
  the order things happen. They were in the order of codes nobody sees.
- **The names in the lists of Organization admin have no line under them**, as in every other list: it comes under the
  pointer.
- **The calendar marks today, and today only, with a filled circle.** The day it's on, as the first of a week after
  Forward, had the same one; it has a thin ring now.
- Leave's Team calendar holds one stream of changes open instead of two, and so does a workspace's page with balances;
  a browser allows six for each server.
- **What is drawn in the calendar or the timeline follows the form**: another type picked there gives the entry or the
  bar behind it that type's name and color. It kept those of the first type until the booking was saved.
- `<os-calendar>`: the other months' days, the hours beside a day, "2 more" and the weekend's names are dark enough to
  read (4.5:1), a day's hours show a ring when Tab stops at them, and an entry's ring stands out from any color.
- **A long name on a narrow timeline breaks at a syllable** ("Administra-tion"), in browsers that don't hyphenate it
  themselves too. It broke at any letter.
- **`<os-timeline>` shows which booking has the focus**: a ring around the one that Tab or an arrow key went to.
- Tab no longer stops at something unseen on a page with a timeline, calendar or list, and a booking or a section it
  goes to isn't left behind the phone's bar.
- **A booking form opened for a resource on a workspace's page keeps it.** Now and then the resource was gone again a
  moment later, as the timeline behind the form finished loading.
- In larger text on a phone, a time in the booking form shows both its arrows, also in a font with wide letters; the
  later one was cut off.
- A timeline first drawn, or moved to another period, while the page hides it (in a tab, or in a window behind others)
  is drawn right once it's shown. It could show a single day across its whole width, or an empty header.
- **A bar held while the timeline's width changes** (a window made narrower, a phone turned, a panel that opens) no
  longer lands on days nobody pointed at. A year fits its days to the width, so a bar dragged, resized or drawn there
  could end up months away, and be saved. Where other days come under the pointer, the bar now goes back to where it
  was, as with Escape, also when the page moves the timeline; elsewhere the drag goes on, and the view stays where it
  is.
- A bar just dropped stays in sight on a page that gets higher or lower, as when a line of yours appears above or below
  `<os-timeline>`. If its width had changed while the bar was held, the timeline went back to today.
- **Screen readers hear the days on screen** as the timeline's axis is named: "Time axis showing Dec 13, 2026 to
  Dec 24, 2026", in a day with the hours. The dates could be months off and didn't follow Back and Forward, and a
  year's were "00:00 to 00:00".
- Leave: **Record leave with nobody in People yet** says so, and leads to adding a person. The form showed an empty
  "For" list with nothing to choose. The dialog now also says when the people are still loading, and why when they
  can't be read, with "Try again".
- Leave: the dialog that "Record leave" opens is called that too, no longer "Request leave".
- **A new workspace's list of templates** no longer names Leave, Equipment & rooms and Resource planning twice each:
  a product is added under Products, which makes its workspace. The API says which product a template is for: `product`
  of `GET /v1/templates`. A template that finds a resource here as another resource type names it now, and what
  refused one template is gone when you choose another. Each thing wrong with a template's file, or with any
  other field, has a line of its own.
- **The booking form's notes** say who is over capacity, name days without a time ("from Jan 7, 2027", not "from Jan 7,
  2027 12:00 AM") and say once what holds for two people alike, as do the timeline's. The API's warning
  `booking.over_capacity` has `resource_name`, as the refusal has.
- **The details of a person or an item** list each booking once, under its own workspace. Under "Leave" stood a person's
  projects too, and a leave stood again under "Planning".
- **"New booking" asks before it drops what was entered** (its "Close", Escape, the browser's Back), as every other form
  does, and Back over a resource's details closes the form alone. While a booking is being saved, its form stays open.
  `<os-booking-form>` tells a page of your own the same: its properties `edited` and `saving`. The form that the
  timeline, the calendar and the list open themselves asks too, however often you press Escape.
- **What stands in the way of half a day is said in words**: "already away (Dec 28, 2026, the afternoon)", where a form,
  an approval or a bar dropped on the timeline said "12:00 PM – Dec 29, 2026, 12:00 AM". Whole and half days are those
  of the workspace, whatever zone the times are in. For a page of your own, `createTranslator` takes them as `days`; it
  reads each text when it is first said, so it warns of a broken one then, no longer when it is made.
- Planning: "New allocation" without any project leads to the form for one.
- **"Delete" in a booking's menu asks first**, and names the booking, in the timeline, the calendar and the list, on a
  page of your own too. Equipment's plans no longer offer it: cancel the booking, which keeps it in the lists.
- **On Rooms, a booking moves only after a question**: from when to when, and who will be told.
- **The bookings' CSV file names who a booking is for and who made it**: `created_by` was an id. The ids are in two new
  columns, `booked_for_id` and `created_by_id`, between `tentative` and those of the custom fields.
- **Some refusals say why**, not only that a value isn't valid: a field that can't be unique, a second rule of the same
  kind for a resource, a substitute whose last day comes before the first.
- Leave: **HR can record leave for someone who is leaving**, up to their last day. As soon as a person had a "Left"
  date, even one months away, the form no longer offered them.
- **"Export CSV" saves the whole period that the toolbar names**, as the guide says. In a week or a month
  wider than the screen, it saved only the days in view.
- **Approvals name what is booked when a request is for nobody's account**, as for a person without one. They named
  whoever entered it, as if it were theirs.
- Days off show as the days they are where they were booked, whatever time zone you chose for yourself: in Approvals
  and My bookings, on a booking's page and in a resource's agenda. Someone far away saw a day more, with hours.
- A notification says its comment once. Some said it twice.
- The booking form names the person that a booking is for, also when they have no row of their own. It showed an ID.
- On a phone, the hours of an allocation stand under the person's name in the booking form. They covered it.
- **An item's page names the person whose loan it is.** Where the desk had handed the item over, it said "Out with" and
  the name of whoever works at the desk.
- A product's workspace opened by a link that books there or opens an assistant's proposal shows its own product in the
  header and the navigation. They named the product used last: "Leave" over Equipment & rooms.
- **"Saved." comes in the language just chosen** in your profile, no longer in the one before, and a product that is
  switched off says so in full on a narrow screen.
- **Drawing on a colleague's row in the Team calendar** no longer opens a request for your own leave: it says that HR
  records leave for others.
- **Resource planning's warning over 100% no longer calls leave planned work**: it says who is away and on which days.
- **On a phone, why an action in a list was refused** no longer hides behind the bar at the bottom.
- **An archived project says "Archived"**, no longer the status it had before.
- **The mouse wheel no longer changes a number field** that has the focus: it scrolls. A number could change without
  being seen, in the app and in `<os-booking-form>`.
- Buttons that are switched off can be read: their text was too faint.
- The buttons beside "People" appear together. "Add a person" came last and pushed the others away, so a tap could miss.
- **Screen readers hear what an import or an invitation did.** The message came into the page together with the part
  that is read out, which many of them pass over.
- A form in a dialog fills the dialog's width; there was an empty strip on its right.
- **Where bookings are by days, the timeline's tips name days**: under the pointer, and while a bar is drawn, moved or
  resized ("Jan 18 – 20, 2027"). They named midnights, the last one a day late. The tip of a bar that has the focus
  goes with the focus; it stayed until the pointer crossed the timeline.
- **Equipment & rooms: an item's details offer the time you searched for.** Opened from Find & book they start with its
  days and times, from Rooms with the day shown there. They always started with the next hour, taken or not.
- **Equipment & rooms: with another start in a form, the end keeps its time of day over a clock change.** In Berlin, a
  booking from 10:00 to 11:00 the next day ended at 12:00 once its start was set to March 27, 2027.
- **The calendar's today is the shown zone's.** It marked the browser's day and drew the line of the time at the
  browser's hour, so for a room in another time zone both were off by the difference, by up to a day. And in a page
  left open, today's mark moves on at midnight; it stayed on the day before until something else was loaded.
- **The timeline and the calendar open on today in the zone shown.** Without a `date` they took the browser's day, so
  Leave's team calendar and the planning schedule could open on the day, week or month before or after. And one that was
  left open over midnight no longer goes back to today, away from where the user was, when the page changes a setting.
- **A dragged booking keeps its times of day over a clock change.** On the timeline and in the calendar, a bar from 10:00
  to 11:00 the next day ended at 12:00 once it was dragged to March 27, 2027, in a browser set to Berlin time.
- **A booking type's approval stages know Leave's "Manager" field.** The stage read "As saved (manager)", and a new stage
  couldn't use the field. Every field that names a resource can be chosen now, as the API always allowed.
- **A plugin's field types and rules have names.** The lists of an organization's administrators offered
  "products.location" and "products.qualified"; now they say "Location" and "Qualified people only". What a template makes
  read "Location (Something went wrong.)" for such a field. A plugin brings the names as its texts `<type>.name` and
  `<kind>.name`. A field for a resource, such as a person's manager, is called one too.
- **"Settings (JSON)" is asked for only where there are any.** Every field or rule of a plugin's type had the box, also
  one that takes no settings, as those of the products, and a field for a resource. `GET /v1/plugins` names those
  without settings in `field_types_without_settings` and `rule_kinds_without_settings`.
- **The type of a custom field is no longer cut.** "Personen und Gruppen" had too little room in German, even in a wide
  window. On a phone, a field's label and its type have a line each.
- Changing the language no longer raises an error in the browser's console.
- A client that goes away in the middle of a request (a closed tab, a lost connection) is no longer logged as a server
  error with a traceback, but as a line at debug level. This is for the scheduling API, with its picture uploads, and
  the MCP server.
- **Stopping a worker ends it cleanly at any moment** (`open-scheduler worker`, the app's, `Scheduler.run_worker`). Now
  and then, mostly right after its start, it ended with "release unlocked lock", a traceback and exit code 1. Jobs it
  had claimed just before the stop are run before it ends; they waited 5 minutes for another worker. For this,
  `run_worker` claims in a thread of its own, as `start_worker` does, while the thread that called it waits.
- Stopping a worker no longer logs "Exception during reset or similar" with a traceback now and then. A connection that
  really fails is logged as before. SQLAlchemy before 2.0.22 can still print an error from its own clean-up then; the
  images ship a current one.
- **Importing people from CSV names a refused row by its number in your spreadsheet**, the header being row 1 and empty
  rows counted; it was at least one too low. A date it can't read is shown as it stands there, and a file of more than
  five million characters is refused before it's sent. Importing equipment names a field by its label, not its key, and
  the keyboard goes along from step to step, as it did for people.
- **An organization can't lose its last administrator to an empty group.** Taking the administrators' role from the last
  person who had it went through as long as any group had the role, even one without members, or a disabled account did;
  so did changing the role itself. Now it's refused until somebody else has the role. The same goes for a host of your
  own whose hooks have a `UserDirectory`.
- Leave of your own that you can't cancel or change yourself any more says to ask HR, on its page and in its details,
  and both name it by its kind, not by your name.
- When you request leave for a colleague whose private leave you may not see, the page says only that they have
  something else on those days. It said "planned on projects", whatever it was.
- The equipment report names its results by the days you picked, not only "Other dates".
- "Book" on an item's page that was open for long finds the next free time again.
- An organization's admins are told when a plugin's script couldn't be loaded, and can try it again.
- Why a webhook's delivery failed is said in your language. The API adds `error_code` and `error_params` to each attempt.
- Asking for more units than there are says how many there are, not "already booked".
- The keyboard's focus stays in the timeline's toolbar when its width changes.
- A worker that stops before its jobs are done names those that still run in the log.
- A plugin can no longer be named `app`: it could replace the web app's own texts.
- Long names without a space wrap beside a box and in a new workspace's preview.
- **While a large import or change holds an SQLite database, others are told so.** What they save waits up to half a
  minute and is then refused with "The server is busy … Try again in a minute", in the API with 503 `database.busy` and
  `Retry-After`, not with an internal error. The app's pages go on loading meanwhile, however many people save, and so do
  calendar feeds, service mode and an assistant's reading tools; one whose proposal can't be kept is told when to try
  again. An email or webhook sent meanwhile isn't sent twice, a reminder or another background job runs a minute later
  instead of being lost, and an AI answer you paid for is kept: a described booking still opens, and a workspace's setup
  finishes once the import ends. "Delete my data" on a visitor's page says that the server is busy, not that it's done,
  while an email to them could still go. On PostgreSQL bookings go on during an import, and adding a category doesn't
  wait for the check of one.
- **On PostgreSQL, a booking of several items no longer fails, or ends an import**, when the import changes the same
  items. Two imports into the same category or type take turns.
- On PostgreSQL, adding, editing or importing people no longer fails when at that moment somebody asks for leave under a
  limit on how many may be away, or an admin deletes a team's group. Nor does adding an item by hand while an import
  brings the same value of a field whose values must be unique, or deleting a location while a person is deleted under
  Advanced.
- **A workspace's setup by AI** whose server stopped while the model wrote ends by itself a few minutes later than
  before, so that a finished answer isn't thrown away; "Stop writing" ends it at once.
- A server that stops writes to its log which AI calls it couldn't count any more, with their tokens.
- **"For" shows only to those at the desk who may book for others.** A role that only hands items over saw it, and was
  then refused.
- Leave's calendar, Planning's Schedule and a workspace's page say a refused change once, above the plan, not twice.
- A quota's balances are up to date right after its settings are saved.
- **Earlier years of an allowance keep their numbers** when a leave type stops or starts counting against it: a quota
  remembers from and until which day it counts each booking type, also when old leave is changed or usage is computed
  again. After a private type such as Sick leave stops counting, the years it counted in stay hidden from those who may
  not see it. Without carry-over the later years show; with carry-over they stay hidden too, since what is left goes on
  from year to year. In the API, `counted_days` of a quota says the days. Migration 0028.
- **Who booked nothing all year carries over too** in a quota per user: the users of the workspace's resources get what
  they have left, like everybody else. Leave always did this. Within an hour after the update, these people get what
  they had left of the last period, and of older ones whose carried days are still valid. Each is a
  `quota_grant.created`, which goes to the webhooks that listen for it.
- **Who left before the new period begins no longer carries days over**, in Leave too. Days they have already stay.
- **Carry-over keeps private leave to itself**: "Carry over now" gives no numbers to an admin who may not see the
  private leave in them (in the API, `created`, `updated` and `unchanged` are null), and turning carry-over off after a
  private type has left the quota takes someone who may see it.
- An assistant's view of balances follows the same rules of privacy as the app.
- Deleting an equipment category, a resource type or a booking type while somebody books, adds or imports something of
  it no longer fails on PostgreSQL: it waits, and says that it's in use.
- **A long description on a resource's page folds to four lines**, with "Show more", so that "Book" stays on a phone's
  first screen.
- **An invitation's actions are a menu**, as a member's are: at 1440 px they ran out of the table, in German cut off.
- **"Try again" on the Plugins page reads everything again at the first press**, also while a part is still loading.
- **Escape closes the dialog on top of a page of your own**, not the booking form under it.
- **Ctrl+C right after a command was started** is the line `error: stopped`, not a traceback, and is no longer lost
  while the command loads.
- **A stop while another process writes to the SQLite database** ends `app migrate`, or a server that is starting, at
  once. It took up to half a minute, longer than `docker stop` waits.
- **A timeline's week shows all seven days where they nearly fit**, instead of leaving the first one out to the left,
  and Back and Forward open a week on its first day. "Today" in a year wider than the screen shows today.
- **A timeline's rows and its name column grow with a larger text**, and a long name takes two lines where the column
  can't grow any further.
- **On phones 340 px wide or less** the controls over a calendar, a list and Equipment's plans take two rows, not three,
  and "Find & book" cuts no day.
- **The question before a move or a deletion closes, and says why, once somebody else has changed the booking.**
- **A limit per group says when there are no groups yet**, and where to make one.
- **A booking dragged one row up right after pointing at it is moved.** Its own fading tip caught the pointer, and the
  booking went back without a word.
- **Rooms and All bookings: nothing is booked past an item's last day**, also with "Book" and in the form, and a booking
  there can't be made longer or moved later than that. An item no longer offered, or of an archived category, has a row
  only while something is booked in it.
- **A message that something couldn't be loaded goes once it could be**, and a change refused twice is said twice.
- **A booking link's dialog says why nobody can book through it**, as the list in Settings does.
- **A quota's balances add up**: "Used" no longer includes what is only requested, which stands beside it: under
  Advanced, in `<os-balances>`, in the CSV file, and for a screen reader on My leave. The API's `used` still holds both,
  and so does the CSV's with `headers=keys`.
- Escape on a booking that was opened together with its item by the address leads to the item's dialog. On a slow line
  the keyboard was left on the page behind it. A dialog opened with a double click closes at the first Escape.
- **Going to other days and back while they load** keeps what is shown, in the timeline, the calendar and the list: the
  slow answer took its place, or its failure was told.
- **A booking that arrives while the page is open shows whose it is**, also in the question before it is moved. If it
  was cancelled, declined or deleted while you were moving it, the message says so. For developers: a live `booking` change
  carries `users`, the names of its people.
- **More of a timeline holds larger text**: a long name takes two lines before it is cut, what is said under it, such as
  "No longer offered", stays in sight, and the utilization percentages grow. On a phone the bar at the bottom breaks no
  word, and the toolbar keeps its height from month to month.
- **A week's days share the timeline's width** also after a bar was held while the window changed, and are never
  narrower than their names. A link to a week's last day opens on that day at every width.
- Ctrl and the wheel, or a pinch, zoom the page over a timeline as everywhere else.
- "Make one under Groups" in a category's settings asks before it drops what you entered.
- **A timeline's rows stay where they are scrolled to** when a booking changes, also with a filter or an item that is
  no longer offered. They jumped back to the top.
- **A stop ends the server with anyio 4.17 or newer too**, which a new installation with pip brings, when a request
  waits for good. A second Ctrl+C no longer waits up to half a minute when requests have all the threads.
- **Changes at the same moment** no longer fail: moving a series while somebody deletes its category, "Delete my data"
  while staff cancels another booking of the same visitor, and swapping a person in Resource planning beside a change of
  what a quota counts.
- **An email that has to be sent again keeps its `Message-ID`**, so mail programs can tell it's the same one.
- **A command called in a process that took a stop earlier** no longer ends that whole process, and a request cancelled
  by something other than a stop is logged with its traceback again.
- **A live page learns within about a minute** that somebody was renamed or removed: their old name could still arrive
  for up to 15 minutes. A host isn't asked at every event any more for somebody it doesn't know.
- **An installed plugin that can't be imported** is named with its own error, not with one from a second import.
- **A host that runs the server in its own event loop** (`await uvicorn_server(...).serve()`) keeps that loop when the
  server ends, and threads that first ask `open_scheduler_app` for different names at once no longer block each other on
  Python 3.14.
- **An item that is no longer offered** shows on All bookings and on Rooms only where it is booked in the days shown,
  whichever way you came to them, and All bookings says when that is why nothing is listed. In a page of your own, the
  timeline's `resources-if-booked` goes by the days shown too. A booking form says once that a day is past an item's
  last, and "Book" leads to that sentence.
- **A message that the utilization couldn't be read** stays until it can be, and `os-loaded` waits for that.
- **The keyboard's focus** is back on an item's "Actions" after "Booking link" in the Catalogue, and a page that is slow
  to load no longer takes it from a button you already chose. Looking for a group that isn't there no longer brings up
  "Discard your changes?".
- **In a narrow timeline** a long name gets its second line before the note under it.
- **German:** the balances' CSV and the leave card say „Beantragt“, as the lists do.
- **Deleting a category or an account** no longer fails while the daily reminders about its qualifications are written.
- **An import's events** name new rows in the file's order, and tell each new one its place after the moves written
  with it.
- **In Safari, text typed into a field** of the app while the page was still loading something could be lost.
- **A list's filter** keeps the text typed while the list is still being read; in Safari it could be lost, on other
  people's pages too.
- **A row that comes or goes with a booking**, above the place where you are reading, no longer shifts a timeline's
  rows.
- **Deleting an organization** no longer fails on PostgreSQL because something else in it ends at the same moment: the
  deletion of an account or a category, a reminder of a qualification, a booking, an import or a carry-over.
- **Deleting an account** no longer fails on PostgreSQL because one of its organizations is deleted at the same moment.
- **Two people changing the same data at the same moment**: if PostgreSQL has to refuse one of them, that person reads
  that nothing was saved and to try again, instead of "Something went wrong on the server". The API answers 503
  `database.conflict` with `Retry-After`.
- **Deleting an account or removing a member** also finishes when the person's roles and calendar feeds in an
  organization can't be deleted at that moment: those in their other organizations go all the same, and the rest is
  tried again every hour until it has worked.
- **A colleague invited from their entry in People** who joins with a link that an admin passed on is linked to that
  entry, also on a server that sends no email. Before, they read "You're not in People yet" until HR linked them by
  hand. Whoever joined like this before is linked under "Link to an account" on their page. Give such a link only to
  that person, as "New link" now says: whoever joins with it sees their leave.
- **A person's page** tells an Email that is only not verified from one that isn't their account's: the first is said
  calmly, with who can verify it.
- **After an approval that isn't the last**, Approvals and the request's own page say whom it waits for now.
- **A project made from a new allocation** leads back to it, with the project chosen.
- **"Choose a product"** goes on where the setup was left, not past the country and the time zone.
- **HR's leave form** is sent with "Record leave", the words that open it.
- **Searches for people, accounts and items** say to type a name.
- **`open-scheduler app serve`** says in one line that its port is taken, and which setting changes it.
- **An owner invitation** withdrawn while it is being accepted no longer leaves the role it gave, unless nobody else is
  an admin.
- **An empty field** says that it has to be filled in, instead of naming the request's field, and a text that is too
  short or too long says how many characters are allowed. What was said of a field goes when the field changes.
- **Inviting from People** says whom to select while "Invite" can't be pressed, and on a server without email it leads
  admins to the invitation's link.
- **A new item** starts in the organization's site when there is only one, so looking for that site finds it.
- **The README and the self-hosting guide** show how to start without Docker, and what a checkout needs first.
- **For hosts:** `Scheduler.purge_user` takes `only_if`, for purges that are repeated; `purge_group` runs again after a
  deadlock; `delete_tenant` stops at the second try when a row of your own still points at the tenant. The optional
  hook `member_has_email` lets People tell another email from one that is only not verified.

## [0.1.1] - 2026-12-24

Two fixes, and current versions of what the images ship. The database and the settings stay as they are when you update
from 0.1.0. If you use the public holidays of a country named below, look at its calendar afterwards.

### Changed

- Bryntum 8.0.3 is what we test with and what the app ships. The packages take 8.0.2 or a later 8.0 patch, as before.
- The images ship newer versions of their Python dependencies, among them FastAPI, Uvicorn, SQLAlchemy and
  cryptography. The lowest versions the Python packages accept are the same as before.
- **Public holidays** come from a newer `holidays` package (0.111), which corrects some countries, also for dates
  already planned: Belarus, China, India (Holi and Mahavir Jayanti move by a day in 2027), Mauritius, Morocco, Oman,
  Thailand and Vietnam. In **Morocco**, New Year's Day and the second days of some feasts are now in the category
  "government": add it to the calendar's holidays to keep them. Calendars show the change at once; leave already
  booked keeps the days it was counted with until its quota is recomputed.

### Fixed

- **Stopping** `open-scheduler serve` and `worker`, and the app's: a SIGTERM or Ctrl+C that came while Python was
  collecting garbage could be lost, and the process ran on until it was stopped again or killed. And on Python 3.11 to
  3.13, a stop that went well could still end with 130 rather than 0, depending on what ran at that moment.
- An organization chosen in the header's list as soon as the page is drawn stays chosen.

## [0.1.0] - 2026-12-23

The first release of Open Scheduler: a self-hosted, MIT-licensed app for leave, equipment and rooms, and project
staffing, and the scheduling engine underneath it, which you can build into your own product. It completes the v1
roadmap ([docs/roadmap.md](docs/roadmap.md), M1–M10). This is a 0.x release: complete enough to use, and its APIs may
still change before 1.0.

0.1.0 offers three products, which an organization adds from the app at setup or later. Each has its own pages,
roles, setup questions and emails; Leave and Resource planning share one list of people and locations:

- **Leave** ([guide](docs/products/leave.md)): requests approved by the manager, then HR; allowances per location
  with carry-over and pro-rating; the team calendar; reports.
- **Equipment & rooms** ([guide](docs/products/equipment.md)): finding and booking items and meeting rooms;
  qualifications; check-out, return and overdue loans at the desk; the catalogue with CSV files and QR codes.
- **Resource planning** ([guide](docs/products/planning.md)): people and open roles by team, allocations to projects
  with budgets, utilization, reports.

**Try it** with Docker Compose ([quick start](README.md#quick-start)): after setup, "Try it with sample data" makes a
separate sample company with all three products. The app's image is `ghcr.io/open-scheduler-hq/open-scheduler`,
tagged with the version; [self-hosting](docs/self-hosting.md) covers PostgreSQL, email, HTTPS behind a proxy, Helm,
backups and upgrades.

**Build it into your product:** the engine runs embedded in a Python app (FastAPI, Django or Flask), or as the headless
engine image `ghcr.io/open-scheduler-hq/open-scheduler-engine` for a backend in any language, with web components and
React components for the UI ([getting started](docs/getting-started.md)). The packages are on PyPI (`open-scheduler`,
`-ai`, `-products`, `-app`) and npm (`@open-scheduler/core`, `elements`, `react`), and the Helm chart on GHCR
(`oci://ghcr.io/open-scheduler-hq/charts/open-scheduler`).

The core is and stays MIT, features never move from free to paid, your own AI key is never metered, and there is no
telemetry ([our promises](README.md#our-promises)).

### Changed since 0.1.0-rc.1

Fixes only: no migration, and the API and the settings are the same.

- **Invitations from People** end with what they were sent for: once the person is removed, has left, or their Email is
  changed or cleared, accepting one is refused (403 `invitation.not_allowed`). Before, an invitation sent to a mistyped
  address still let that address in after the Email was corrected. After correcting an Email, invite again.
- **Signing in through a provider** makes no account when only an invitation lets the person in and it can no longer be
  accepted (`oidc.not_allowed`). Before, it made an account that belonged to no organization.
- **Custom fields:** a person or an item saved before the organization's own fields were on screen keeps their values.
  Before, it lost them.
- **Equipment & rooms' and Leave's settings** show what the server stored as soon as they say "Saved.", and compare the
  next change with that: "Check them again" for a category no longer undoes limits just saved, and saving the limit per
  person twice no longer makes two.
- **The products' dialogs** no longer show the last person's or item's check or refusal under the new name.
- **Answers that come late**, on a slow connection, no longer undo what you do meanwhile: a workspace made from a
  template before its fields are on screen gets the template's values; "Describe it" doesn't replace what you began to
  type; a page opened from a link stays, and its message with it. A message about one workspace doesn't follow to
  another, and a refusal on screen follows a changed language.

### Added

- **The scheduling engine** (`open-scheduler`, Python 3.11+): resource types and booking types with custom fields,
  a resource tree per workspace over resources shared within a tenant, and one capacity model for exclusive booking,
  shared capacity and partial allocation, with a conflict check that holds under simultaneous requests. SQLite or
  PostgreSQL, with its own tables and migrations, and every query filtered by tenant; SQLAlchemy 2.0 (from 2.0.4) or
  2.1. A SQLite file is used with a write-ahead log (WAL): while the app runs there are `-wal` and `-shm` files beside
  the database, so a running database must not be copied file by file, and it must be on a local disk
  ([docs/self-hosting.md](docs/self-hosting.md), "SQLite's files"); an engine a host passes in is left as it is. On
  PostgreSQL, `migrate()` needs two connections at once, one for its lock, and raises a `RuntimeError` within 10
  seconds when the engine gives only one.
- **Rules:** working hours, public holidays by country and region, blocked periods, time zones, half days, minimum and
  maximum length, notice and how far ahead; bookings inside working hours, starting and ending in them, or with at
  least some in them; series expanded on the server; approvals in one or more stages with substitutes; quotas and
  allowances with pro-rating, carry-over and expiry, and balances; tentative bookings; rules that look across
  resources ("max N away", qualified users).
- **Permissions and privacy:** roles per workspace (view, book for self, book for others, approve, administer);
  other workspaces see busy or free only; private booking types and fields. Writes ask targeted actions, each with a
  `Write` (or `Upload`) target that says what changes: `resource.write`, `resource_type.write`, `calendar.write`,
  `file.write`, `node.write`, `booking_type.write` and `quota.write`, and `principals.search` for directory searches.
  `decide()` answers them; **a host whose hook refuses actions it doesn't know must allow these**, or admins can't
  manage resources, types, calendars, pictures, trees, booking types and quotas.
- **The REST API** (OpenAPI), mounted in FastAPI, Starlette, Django or Flask with your own login through hooks, or
  called without HTTP. Domain events, live updates over server-sent events (across instances through PostgreSQL's
  LISTEN/NOTIFY), signed webhooks, a job queue in the database with an optional worker. The app and the engine
  compress answers to reads of 1 KB and more (GZip; not the event stream), and an app with a server of its own can
  with `open_scheduler.server.CompressedReads`.
- **Plugins** through entry points: routes, job kinds (`JobKind(max_running=...)` limits how many run at once in the
  whole instance), event handlers, permissions, tables, field types, rule kinds, notification channels, settings and
  UI modules. Built in: ICS calendar feeds, CSV export and notifications.
- **Files and pictures** on local disk or any S3-compatible store; a resource's page with a QR code.
- **UI packages:** `@open-scheduler/core` (typed API client, live updates, translations),
  `@open-scheduler/elements` (`<os-timeline>`, `<os-calendar>`, `<os-list>`, `<os-booking-form>`, `<os-balances>`:
  filtering, tree grouping, utilization, light and dark, phones and touch) and `@open-scheduler/react`, built on
  Bryntum Scheduler, Grid and Calendar Community. A booking's text reads at 4.5:1 or more on any type color, in light
  and dark; another workspace's bookings fade only their fill (`--os-other-opacity`, `--os-other-text-color`).
  `<os-balances>` shows four cards, the person's own first, then "Show all" (`limit`).
- **Service mode:** `open-scheduler serve` and the engine's container image, for a backend in any language, with
  JWT/JWKS sign-in and role mapping. Examples: FastAPI, Django, Flask, Spring Boot, plain HTML and React.
- **Releases:** a tag publishes the Python packages to PyPI and the npm packages to npm by trusted publishing, with
  signed provenance and no stored token, and the Helm chart to GHCR as an OCI chart; the GitHub release attaches
  every sdist, wheel, npm tarball and the chart, each attested ([releasing](docs/developers/releasing.md)). `just dists`
  builds everything a release publishes into `dist/` and checks it (`scripts/check_dists.py`), locally and before
  any upload; the Python packages are built with a build backend pinned by hash (`python/build-constraints.txt`), a
  re-run skips a file only when the registry holds the same bytes (`scripts/check_published.py`), and a release
  tag spells the version as Python or npm does (`v0.2.0rc1` or `v0.2.0-rc.1`).
- **The app** (`open-scheduler-app`): first-run setup, organizations, local accounts, any OIDC provider, a second
  factor (TOTP; an organization may require it, and who can sign in only through providers that check one themselves
  is exempt, API tokens included), invitations, API tokens, email over SMTP (a saved password is asked for again when
  the host, the port or the username changes), notifications, admin screens for people, roles, workspaces, resource
  and booking types, calendars and quotas, and the web app. One container image, Docker Compose files and a Helm
  chart; an admin recovery command.
- **Templates** (`open-scheduler-products`, the plugin `products`: `products.leave`, `products.equipment` and
  `products.planning`): the ready-made workspaces under the three products, for vacation and absence, equipment
  booking and project staffing, each with sample people, things and bookings; an admin also makes a workspace from
  one under Advanced → Workspaces. A vacation needs a working day in it: a weekend or a holiday alone is refused.
- **AI with your own key** (`open-scheduler-ai`), off until an admin adds one: Anthropic, OpenAI or any
  OpenAI-compatible endpoint; setting a workspace up from a description; booking from a sentence; an MCP server
  through which a person's assistant reads their schedule and proposes bookings, never given the values of private
  fields. The AI only suggests; a person confirms. At most two AI setup turns run at once in the whole instance, and
  one per organization, which leaves room for email and webhooks.
- **English and German throughout.** Dates, times and the week's first day follow the locale, also a first day asked
  for in the tag (`en-US-u-fw-mon`) in browsers without week data, such as Firefox. A resource type's capacity unit can
  have a text per language with a singular ("1 seat", "10 Plätze"): `capacity_unit` takes a string or texts by
  language, and reads give the string and `capacity_unit_texts`.
- **A required yes/no field must be answered:** forms ask with two radio buttons, Yes and No, neither picked at first,
  and No is an answer. A yes/no field that isn't required stays a checkbox.
- **`os-view-change`** names the whole period the view shows as `start` and `end`, and what's on screen as
  `visibleStart` and `visibleEnd`, on the timeline and the calendar.
- **Drawing in the calendar** shows the entry in the name and color of the booking type its form starts with.
- **The utilization strip reads without color:** lines mark full and over-booked cells, and each cell has a text
  alternative with its row, period and percentage.
- **The app is its products** (M10 spec §2.4, §2.5, §8): an organization's pages are its products' pages, in a sidebar
  (on a phone, a bar at the bottom) with a switcher in the header; a page shows to the people whose roles hold any of
  its permissions (`GET /v1/me?workspace_id=` answers them, as a hint for UIs). Admin → Products adds a product through
  its wizard, switches it off and on and deletes its data (`DELETE /api/app/v1/products/{id}`). The scheduling screens
  are under Advanced (`/o/<org>/admin/advanced/…`). After setup, the start page asks for the company (country, region,
  time zone and language, the organization settings the products start from), the products and people, and resumes
  after a reload; "Try it with sample data" makes a separate "Sample company" with every product
  (`/api/app/v1/sample-organization`) and opens its Resource planning Schedule.
- **Products** (M10 spec §2): a plugin's `products()` hook declares complete systems an organization adds in one step
  (a template, a wizard, roles, pages, notice texts), checked when plugins load. `session.products.activate()` makes a
  product's workspace, roles and records in one write, and a second call changes nothing; a workspace's `product` says
  which product it belongs to (migration 0024 adds it), and the `product:` external ids are reserved for them. A
  product's roles are given only in their scope (422 `role.scope`), and its bookings' notices use its own texts. The
  app lists, adds and switches products (`/api/app/v1/products`). Writing one:
  [docs/developers/products.md](docs/developers/products.md).
- **People** (M10 spec §4), in the plugin `products`: the organization's people, shared by the products that hold
  people. The Person type has Email, Team, Job role, Skills, Manager, Location, Joined and Left. Locations are calendars
  with their holidays, week and time zone, and each person gets a calendar of their own under their location's. People
  are placed in every People workspace under their team, linked to the account whose verified email is theirs, imported
  from CSV by Email, and removed (deleted, or anonymized when bookings use them). A nightly check repairs what drifted.
  Under `/v1/plugins/products/people` and `/locations`, with five permissions (`products.people_manage`, …).
  Hosts answer the optional hook `verified_member_by_email`; `SchedulerSession` has `verified_member_by_email()`,
  `known_user()` and `now()`. `GET /v1/plugins/products/directory` says whether People is set up and which of
  its writes the caller may make. The Person type and its built-in fields can't be deleted or retyped (409
  `products.person_type_kept`, `products.person_field_kept`). An account that leaves is unlinked through the
  library's `purge_user`.
- **People in the app** (M10 spec §4.2, §8.1): the organization's basics set People up (at setup, with the sample
  organization, and when an admin stores a time zone), and an account is linked to its person after each event that
  makes it a verified member: its email verified, an emailed invitation accepted, a sign-in through a provider, a
  confirmed email change, an instance admin's change. The app answers `verified_member_by_email`. A member of an
  organization verifies an email, or confirms a new one, signed in to that account: without its session the link
  answers 403 `verification.sign_in_required`, and it works after signing in.
- **Invitations from People** (M10 spec §4.2): `POST /api/app/v1/organization/people-invitations` invites selected
  persons by their Email, for a member with `products.people_invite`; who can't be invited is skipped with a reason.
  Accepting one gives the products' default roles for an invited employee (`Product.default_roles.invited`), which
  `Scheduler.give_default_roles()` gives. The organization's invitations list them with `from_people`. Each remembers
  its person: `GET /api/app/v1/organization/people-invitations` lists the pending ones (no address) and `DELETE …/{id}`
  withdraws one, for the same members.
- **Leave** (M10 spec §5), in the plugin `products`: the product's declaration (a wizard with defaults by country and
  language; Employee and HR roles; the sample organization's Leave with its sample people), allowances per location
  and leave quota written into each person's own allowance (from the next leave year when a default or location
  changes; a personal allowance always wins), leave types added and counted through
  `/v1/plugins/products/leave/…`, and a reminder to the approvers of a request waiting more than three working days at
  one stage.
- **People and Locations in the web app** (M10 spec §4.1, §4.2, §8.1): the staff directory (search, filters, former
  staff, the last nightly check), a person's page (details, working week, account, removing), adding people by hand,
  importing a CSV file in four steps (columns guessed, a dry run, missing list values added on request), the teams'
  lists, and Locations. People and Locations are in the sidebar; the start page's People step offers importing and
  adding people once People is set up.
- **Leave in the web app** (M10 spec §5.3): My leave (allowances, bridge days, upcoming leave, and a request form that
  counts the working days and what is left while it's filled in), the Team calendar with who is off today, Approvals
  with who else is away then, Reports per leave year with a CSV file, and Settings (leave types, allowances per location, the
  leave year and carry-over, HR's approval, the most of a team away, blocked periods). A person's page shows their
  allowances, where HR sets one of their own or adjusts it. In English and German, without the library's words.
- **Equipment & rooms, the server side** (M10 spec §6), in the plugin `products`: the product's declaration (a wizard
  for sites, opening hours and categories; Borrower, Desk staff and Equipment admin roles; samples with items, bookings
  and meeting rooms), categories that are a resource type and a booking type of their own, own opening hours per
  category and item, qualifications with a last day (the rule kind `products.qualified`), items out of service over the
  bookings they have, and daily reminders of loans due the next working day and qualifications ending within 30 days.
  Under `/v1/plugins/products/equipment`, with the permissions `products.catalogue_manage` and
  `products.equipment_out_of_service`.
- **Equipment & rooms in the web app** (M10 spec §6.3): Find & book (a time, a category, a site and "only what is
  free", starting at the next hour the catalogue is open; each item with what is left, or why it can't be booked then, and a booking form of its own, with "For" for desk
  staff), My bookings with loans out and their due dates, Today at the desk (overdue, to hand over, due back today, out
  of service; a return with a problem note that takes the loan's units out of service), and an item's page, which its
  QR code opens, with what is out of service and the desk's loans and hand-overs. Approvals say when a request's item is
  out of service. Today at the desk also lists, folded, the loans out and due later, and names only the items it shows.
  "Describe what you need" on Find & book, when AI is on: a sentence puts its time in Find & book's fields and opens
  the booking dialog filled in, for an item the person may book; nothing is booked before they confirm. In English and
  German, without the library's words.
- **Equipment & rooms' admin pages** (M10 spec §6.3): the Catalogue (the tree of sites, groups and items, each row's
  actions in a menu, categories
  and their fields, an item's form with its picture, place, retiring and deleting; each category's items downloaded and
  imported as CSV in Equipment's words; QR sheets of a group or of everything), Qualifications (ending in the next 30
  days first, given, changed or taken away with how many bookings ahead aren't covered), Reports (use per item and
  category over a period, out of service apart, with a CSV file), Settings (opening hours, public holidays, closed days,
  sites, and each category's and item's rules, hours and limit per person), and Rooms, the meeting rooms' day and week
  calendar, where drawing books a room. Each page writes through a route of the plugin, in one transaction.
- **Resource planning** (M10 spec §7), the third product: projects with a client, dates, a status and an hour budget,
  made by planners who aren't admins; open roles; the Schedule (people by team and open roles, the utilization row,
  filters by team, job role, skill, project, client and location; planners draw to allocate in hours a day or percent,
  with the hours it adds to the budget shown first); Swap in a person, for all of a role's allocations or a period;
  Projects and a project's page (who's on it, hours by week against the budget); My schedule; Reports (utilization per
  person, team and job role as a table and a heatmap, planned hours per project and client, CSV); Settings (clients,
  the default allocation). A person's hours a day follow their working week (the length most of their working days
  have), and open roles the first location's, unless an admin set them; budgets are then counted again from today. In
  English and German, on desktop and phone.
- **`GET /v1/resources?id=…`**: up to 100 resources by id, with the list's other filters.
- **`barName` extension point and `personName(id)`** (`@open-scheduler/core`): a plugin can name a booking's bar on
  the timeline and its entry on the calendar, in place of its booking type's name; the booking context gives the names
  of the people the read named. Rooms names a booking by its note, else whom it is for.
- **`availability.free_each`**: for one time and up to 100 resources, each one's units left and what a booking of a
  type would draw there, in shared reads. **`bookings.get_many`**: many bookings in one read, as `get` gives them.
- **`booking.reminded`**: `bookings.remind(id)`, for plugins only (403 `plugin.only` for anyone else), changes nothing
  and emits `booking.reminded`, which a plugin's notice kind turns into a reminder.
- **A plugin's reminder about a workspace** (M10 spec §3.12): `workspaces.remind(id, about)`, for plugins only, emits
  `workspace.reminded`, which a notice kind can turn into a notice about the workspace, for user ids or for its admins
  (`"admins"`). Notice kinds name the values that are dates or users (`date_values`, `user_values`), written out for
  each reader. A webhook on `workspace.*` gets the event too, without its `about`.
- **The notification settings name a plugin's notices** by the plugin's own text `<kind>.name`.
- **Every built-in booking and series notice offers `{resource}`**, the names of the booking's resources, so a text can
  say whose leave or which item it is. Leave's request email names the person: "Anna asked for Vacation"; Leave's
  and Resource planning's notices name the person ("Vacation for Anna withdrawn", "Anna's allocation on Apollo
  changed") and Equipment's the item. After a booking is deleted, its earlier notices still say what they said
  only to readers who could see it as it was deleted (the rest read ids only), a deleted or removed person's name
  no longer shows in them, and a missing name reads as a neutral word ("someone", "an item"; plugins set theirs with
  `<key>.missing.<name>`).
- **For plugins:** inside `as_plugin()`, a booking with `override_rules` is saved over a capacity conflict too, which
  comes back as an overridden warning; `RefusalCheck` has the time (`now`) and the workspace's `time_zone`.
- **`<os-balances>` and `<Balances>` take a `registry`**, as the other elements do: a page can replace their texts.
- **`os-new-booking`**, sent by `<os-timeline>` and `<os-calendar>` when a new booking is drawn: a page with a form of
  its own calls `preventDefault()` and opens that instead.
- **`<os-timeline utilization="none">`** keeps the strip off and leaves "Utilization" out of the toolbar, for a page
  where capacity means nothing (Leave's team calendar).
- **A person's page says when their Email isn't their account's verified email** (`PersonOut.email_differs`, for
  people managers), and the host says whether it can tell (`SchedulerSession.finds_members()`).
- **The products plugin's own OpenAPI document** (`python/open-scheduler-products/openapi.json`), from which the web
  app types People's and Locations' routes.
- **A plugin can keep a record from changing** (`protect(action, write, read)`): asked after an allowed targeted
  write, also as a plugin or without hooks; it raises a `SchedulerError` to refuse.
- **A select field may have no options yet** (`options: []`), for lists an organization fills in itself. Applying a
  template to a resource type it matches adds the select options the type lacks.
- **Plugins can widen a decision** (M10 spec §3.2): `widen(check, held, read)` may allow the actions in `WIDENABLE`
  that `decide()` refused, for the plugin's own users; the host's hook keeps the last word. A widened writer never
  reaches private fields: sending a private field of a resource they may not see is 422 `field.private`, and making a
  private field public asks `tenant.admin`.
- **A plugin's route can write as the plugin** (M10 spec §3.3): `session.as_plugin()`, after the plugin's own action
  was allowed in the write. Its events keep the user as actor and name the plugin in `via` (on every event), and
  that plugin's handlers skip them.
- **Kinds, prototypes and copies** (M10 spec §3.6): booking types have a `kind` and may be their kind's `prototype`,
  which takes no bookings; prototype quotas count nothing. `POST /v1/booking-types/{id}/copy` and
  `POST /v1/quotas/{id}/copy` copy them, and a role holding `booking_type.manage:<kind>` lets its holders copy and tune
  one kind's types and quota allowances. Migration 0022 adds the columns.
- **Unique fields** (M10 spec §3.4): a resource type's `text`, `date`, single `select` or `resource` field may be
  `unique`, so no two resources of the type share a value (text ignoring case); a repeat is 422 `field.not_unique`,
  safe under simultaneous writes.
- **Resource fields** (M10 spec §3.4, §3.5): a field of type `resource` holds another resource's id, limited to the
  types in its `resource_type_ids`; a field stage of an approval may name one, and the user of that resource approves.
  `buildField` from `@open-scheduler/elements/fields` edits it as a choice of those resources, given the
  resources. A plugin's field type may read the write's session (`CustomFieldType.reads`).
- **What a booking type books** (M10 spec §3.6): `resource_type_ids` limits its bookings to resources of those types
  (422 `booking.resource_type`); free time refuses the others, and the booking form offers only the type's resources.
- **Rules for some resources** (M10 spec §3.7): any rule may take `resource_ids`, and then applies to those
  resources only, in place of the type's rules of its kind there. The app's rule editor keeps them when a rule is
  edited.
- **Plugin rules read their own tables and answer refusals** (M10 spec §3.8): `RuleCheck.tables`, the write's session
  filtered to the tenant, and `RuleKind.refused_resources`, which the allowed-resources read, the booking form and
  free time ask.
- **Retired resources** (M10 spec §3.15): a resource's `active_until` leaves it out of the timeline read after that
  day, unless a booking of the window uses it or the read sets `include_inactive`. Migration 0023 adds
  `active_until` and the booking types' `resource_type_ids`.
- **A dry run says the working time** (M10 spec §3.9): `working_time`, per resource the working days and hours a
  booking covers by that resource's calendar, quota or not.
- **A balance has its parts** (M10 spec §3.10): `carried_over`, and `used_past` and `used_future` (used by bookings
  that have ended, or not yet), in the balances read and their CSV export.
- **Anonymizing a resource** (M10 spec §3.11): `POST /v1/resources/{id}/anonymize` keeps it and its bookings and
  clears what identifies it.
- **Importing resources from CSV** (M10 spec §3.13): `POST /v1/plugins/csv/resources/import`, the resource export's
  columns back in, matched by external id or a unique field, placed in a workspace's tree by `path`, all rows or none,
  with a dry run. Plugins can allow their routes bigger bodies (`PluginRoutes.body_limits`, up to 20 MiB).
- **Deleting a tenant** (M10 spec §3.14): `Scheduler.delete_tenant` removes every row of a tenant, the plugins' too
  through the hook `purge_tenant`, and its files. The app deletes an organization with it:
  `DELETE /api/app/v1/organizations/{id}`, by an instance admin or the organization's owner, who types its name.
- **A host's own rule can read the token's claims** (experimental): `AuthCheck.claims`, the verified claims of the
  caller's token, read-only, from `JwtHooks` or any host's `request_claims(request)`.

### Security

A security review before the first release covered accounts and sessions, tenancy and privacy, the products, AI and
MCP, the web app, and deployment. What it changed:

- **Sign-in:** an OIDC provider with an `organization_id` acts only within that organization (its invitations, its
  auto-join, links by email only to its own members); `email_domains` limits which addresses a provider is trusted for,
  and an account it makes for an address outside those domains (or its organization's auto-join domains) stays
  unverified until its holder confirms it. A password reset of an unverified account removes its sign-ins at providers
  and its second factor, so the address's owner takes the whole account. A provider bound to one organization exempts no
  one from another organization's "require a second factor". An unverified account can't set up a second factor, and
  verifying or changing an email works only signed in as that account; the confirmation page lets you sign in right
  there. After 20 wrong second-factor codes in a day, codes are paused for a day except from places the account passed
  it recently; the owner is emailed, and a password reset ends the pause. Domains are compared under IDNA 2008, so
  `straße.de` is not `strasse.de`.
- **People:** a resource type says whether its rows are people (`people`); a person's row that no account is linked to
  is someone else's, so booking on it is never booking for oneself, and a refused dry run there shows no balance. A
  person's `active_until` (the Left date) shows only to those who see their private fields, also not through which
  timeline windows list them (for others they leave the timeline once the day has passed), and those who can't see it
  can't clear or set it (`field.private`). Equipment & rooms never takes people into its booking types or its tree. A
  booking's history names who acted only to those involved or allowed to see it. A queued account link is checked again
  when it runs, and People match accounts' emails by domain under IDNA 2008. A person's working week is not private:
  colleagues see it on the timeline anyway.
- **Limits:** a booking lasts at most ten years and names at most 100 resources (`booking.too_long`); a series'
  occurrences last at most ten years together (`series.too_long_together`). A booking's length times its resources comes
  to ten years at most (`booking.too_large`), and so do a series' occurrences together, each counted as at least a day
  (`series.too_large`); a change to one occurrence counts the series' others. A CSV import's `path` names at most 10
  groups and an import makes at most 500 (`csv.path_too_deep`, `csv.too_many_groups`); a tree is at most 20 levels deep
  (`node.too_deep`). Describing a whole template document needs `tenant.admin`.
- **Privacy:** a stream catching up from an old `after` shows bookings only as they are now, with today's type and
  workspace names; a list's `next_cursor` no longer counts bookings the caller can't see. Utilization counts other
  workspaces' bookings as time away, as their busy blocks do, so a workspace's numbers don't tell an absence there
  from an allocation. An open stream asks about every minute whether the user may still view the workspace, and
  ends with `forbidden` when not; the check only narrows (an added group, or a newer token's broader groups, count
  from the next reconnect, and fewer groups reload the page), and a directory that's down is logged and asked
  again. An external id held by a record the caller can't
  see is refused as `external_id.unavailable`, not `external_id.taken`.
- **Webhooks:** at most 20 per tenant (`webhook.too_many`); one that fails 20 times in a row over a day or more is
  switched off. Signing secrets are sealed with the host's key (migration 0026), and the worker seals existing ones. The
  job worker takes turns between tenants, and one tenant's deliveries use at most half its threads. `open-scheduler
  worker` reads `OPEN_SCHEDULER_SECRET_KEY` as `serve` does, and won't start without it on a database that has sealed
  values; `open-scheduler rotate-secrets` rotates only the tables a database has.
- **Data out:** CSV files quote text holding a comma, semicolon or tab whatever the delimiter, and the formula guard
  stays on for requests a browser may send by itself (cookies, cross-site). ICS feeds escape U+0085, U+2028 and U+2029
  and send `X-Content-Type-Options: nosniff`.
- **Storage:** `Database(url)` hides a failed statement's values in errors and logs (`hide_parameters=False` shows
  them), and on PostgreSQL also drops the server's DETAIL and CONTEXT, which quote a row's values
  (`hide_server_detail(engine)` for a host's own engine; `db upgrade` and `db downgrade` too); a SQLite file the
  library opens, with its `-wal` and `-shm`, is kept to its owner (0600), and the engine image's `/data` is 0700.
- **AI:** an organization's own key is never held to the instance's daily ceiling, and its use isn't shown to the
  instance admin. On the instance's key, the model list shows only the model in use and is throttled. One AI setup per
  organization at a time (409 `ai.setup_busy`). MCP refuses invalid Unicode with -32600. Booking from a sentence doesn't
  send other people's names for someone who may book only for themselves.
- **Web and probes:** the app sends `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy` and `X-Frame-Options`;
  the app's and the engine's `/readyz` answer 503 with a coarse reason and log which migrations are behind.
- **Deployment:** the guides recommend Docker's networks (`172.16.0.0/12,192.168.0.0/16`) for
  `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS`, never `*`; the images' base images and the release's QEMU and BuildKit images
  are pinned by digest, with Dependabot configured; the engine's `docker run` example listens on `127.0.0.1` and runs
  read-only without capabilities.

## [0.1.0-rc.1] - 2026-12-23

The release candidate of 0.1.0, with everything above but "Changed since 0.1.0-rc.1".

[Unreleased]: https://github.com/open-scheduler-hq/open-scheduler/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/open-scheduler-hq/open-scheduler/releases/tag/v0.2.0
[0.1.1]: https://github.com/open-scheduler-hq/open-scheduler/releases/tag/v0.1.1
[0.1.0]: https://github.com/open-scheduler-hq/open-scheduler/releases/tag/v0.1.0
[0.1.0-rc.1]: https://github.com/open-scheduler-hq/open-scheduler/releases/tag/v0.1.0-rc.1
