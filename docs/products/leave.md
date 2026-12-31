# Leave

Leave is for time off. People request leave, their manager approves it and then HR, and each person's allowance and
balance are counted for them. Everyone sees who is away on the team calendar. Sick leave, and any other leave type
marked private, shows to colleagues only as "Away".

This guide is for the admins who set Leave up and look after it. Developers who want to build a product of their own
read [Writing a product plugin](../developers/products.md).

![My leave: the allowance, the next time off and a long weekend as cards, the leave to come and waiting, and who is off today](../images/products/leave-my-leave.png)

- [Adding Leave](#adding-leave)
- [People](#people)
- [Roles](#roles)
- [Everyday use](#everyday-use)
- [Pages](#pages)
- [Settings](#settings)
- [How allowances count](#how-allowances-count)
- [Notices and emails](#notices-and-emails)
- [Data out](#data-out)
- [Describe it](#describe-it)
- [Known limits](#known-limits)

## Adding Leave

An organization's admin adds Leave in one of two places:

- **At the first run.** After you create your account, "Set up your organization" asks for your company (country and
  region, time zone, language), then lists the products. Press "Add" under Leave.
- **Later.** Open **Products** in the sidebar (Admin → Products) and press "Add" under Leave.

Leave asks four questions. Their defaults follow your company's country and language, and you can change each answer
later in Leave's Settings.

| Question | Default | What it sets |
|---|---|---|
| First month of the leave year | January: the leave year is the calendar year | when allowances start again |
| Vacation days a year | 30 in Germany, 25 in Austria and the United Kingdom, 20 in Switzerland, 15 in the United States, 20 elsewhere | the allowance of a full-time employee, at every location |
| Leave types | Vacation, Sick leave, Unpaid leave, Training | one leave type per line |
| Most of a team away at once | 2 | how many of a team may be away before a request gets a warning |

**Leave types.** Keep a name to keep that type's settings, change it to rename the type, and add names for more types.
A preset type whose name you remove is archived: nobody can ask for it, and HR can restore it in Settings. The presets
are:

- **Vacation:** needs approval (the manager, then HR), counts against the vacation allowance, half days allowed.
- **Sick leave:** private (colleagues see only "Away"), needs no approval, counts against no allowance.
- **Unpaid leave** and **Training:** need approval, count against no allowance.

A type you add starts like Unpaid leave, and you set it up in Settings, where it can also get an allowance of its own.

**Carry-over** follows the country: in Germany, up to 5 days carry over and expire at the end of March; in Austria and
Switzerland, all that is left carries over and never expires; elsewhere, up to 5 days carry over and never expire.
Change it under Settings → Leave year.

When you press "Add", Leave makes its pages, its two roles and the leave types, and everyone in the organization
becomes an Employee in Leave. At the first run, the next step is People. Afterwards the organization's admins see a
"Getting started" line over My leave, with what is still to do, until all of it is done or they press "Hide this
list".

Under Admin → Products you can also switch Leave off ("Switch off" hides its pages from everyone and keeps its data;
"Switch on" brings them back) or delete it ("Delete the product's data", after you type its name). Deleting removes
Leave's workspace with all leave and its settings. People, Locations and the roles stay, and you can add Leave again.

## People

Leave works on the organization's **People**, one staff list that Leave and Resource planning share. Open it from
the sidebar.

- **Everyone who takes leave is a person in People.** Add people one at a time ("Add a person"), or press "Import CSV"
  to bring in a staff list. The file needs a header row, commas or semicolons, and at most 5,000 people. Name and Email
  are required. People are matched by their Email, so you can import an updated file again later. Give each person's
  Manager by the manager's Email, in the same file or already in People. A location can be given by its name.
- **Fields Leave uses.** **Manager** approves the person's requests first. **Location** gives their public holidays,
  working week and default allowance. **Team** groups the team calendar and counts "Most of a team away at once".
  **Joined** and **Left** reduce the allowance of a part year. Email, Manager, Joined and Left are private: only the
  person, HR and the organization's admins see them.
- **Teams, job roles and skills** are lists you keep under People → "Teams, job roles and skills". When an import
  names a team the list doesn't have yet, its check offers to add it.
- **Locations** (in the sidebar) are where people work. Each has its own public holidays (a country and region), time
  zone, working week and company days off. Setup made the first one from your company. A person works their
  location's week unless their page in People gives them a "Working week" of their own ("Change the week"), as a
  part-timer has. A working week isn't private: colleagues see it on the person's page, as the calendar's shading
  shows it anyway.
- **Someone who leaves.** Press "Edit" on their page and set their Left date: after that day they're hidden from the
  calendars, and People shows them under "Show former staff". "Remove" on their page deletes a person who has no leave,
  and keeps someone who has leave as former staff, without their name and details, so balances and reports stay right.

**Accounts.** A person in People and an account that signs in are two things. They're linked when all three hold:

- the account is a member of your organization,
- the account's email is verified, and
- it equals the person's Email.

This happens by itself, whichever comes first. Someone you invited from their entry in People is also linked when an
admin passes the invitation's link on to them and they join with it, as on a server that sends no email: their email
stays unverified, but the link was made for this person. Until someone is linked, they can't request leave themselves:
My leave tells them to ask HR. HR and the organization's admins can link or unlink by hand on the person's page, under
Account ("Link to an account", "Unlink"). Unlinking doesn't sign anyone out: an organization admin takes the account out
of the organization in Members.

**Inviting.** In People, tick the people to invite (or "Select all shown") and press "Invite". Each gets an email with
a link that joins the organization; accepting it links their account to them. People without an Email are skipped,
and the page says who and why. An organization sends at most 100 invitations an hour by default; past that, the page
says how many weren't sent and offers "Invite them again". When the server sends no email, an organization admin
passes each invitation's link on from Organization admin → Members ("New link"). Give that link only to the person it was
made for: whoever joins with it is connected to their entry in People, and sees their leave.

## Roles

| Role | Who has it | What it allows |
|---|---|---|
| Employee | everyone in the organization, from the moment Leave is added; invited people too | requesting and withdrawing their own leave, the team calendar, their own allowances |
| HR | those you give it | approving the second stage, recording leave for anyone, private leave and everyone's balances, Reports and Settings; across the organization: People, Locations and inviting people |
| Organization admins | the organization's admins | everything |

**A manager isn't a role.** The person named as someone's Manager in People approves that person's requests first,
once the manager is linked to an account. While managers are away, their stand-ins approve for them: each person
names theirs under Account settings → "Stand-ins while I'm away", by picking a colleague's name; Approvals leads there.
A request whose manager has no account goes to HR, who then decide both stages.

**Giving someone HR.** HR has two parts, and HR staff need both. Open Organization admin → Assignments and press "Add
an assignment":

1. Role **HR**, Who: the member (or a group, such as one named HR), Where: **Leave**. Press "Add".
2. Again with the role **HR (organization-wide)** and Where: **Whole organization**.

The first part is HR's work in Leave. The second lets them manage People and Locations and invite people without being
an organization admin. If your organization already had a role named HR, Leave's is called "HR (Leave)".

## Everyday use

1. **An employee requests leave.** On My leave or the Team calendar they press "Request leave", at the top right,
   choose the leave type and the first and last day, and say how much of the first and last day they take. While they
   fill it in, the form shows how many working days that is, what is left afterwards of the allowance it counts
   against, and any warning, such as too many of the team away. They press "Request leave", or "Save" for a leave type
   that needs no approval.
2. **Their manager approves.** The manager gets a notice and finds the request under Approvals, with who else in the
   team is away then. They press "Approve" or "Decline"; "Add a comment" opens a field for a few words with it.
3. **HR approves the second stage.** The request then waits for HR, who approve it the same way. My leave says whom it
   waits for.
4. **Someone is ill.** "Report sick" on My leave, beside "Request leave", opens the same form with sick leave for
   today. The button is there as long as the leave type the product made for it isn't archived, whatever its name is.
5. **HR records leave for others.** HR's button reads "Record leave": its form has a "For" field, so HR can enter sick
   leave or leave for someone without an account. It's sent with the same words, or with "Request leave" where it's
   HR's own and waits for approval. The person's name on the Team calendar opens their details, with "Record leave" for
   them. Someone who is leaving stays in the list until their last day.

Leave that counts against an allowance is taken off what is left as soon as it's requested. The allowance's card on
My leave shows its working days under "Waiting", then under "Planned" once it's approved, and under "Taken" when the
days are over.

A request can be changed or withdrawn while it waits ("Change", "Withdraw"), and approved leave can be changed, also
once it has started: sick leave that lasts longer gets a later last day. Leave that hasn't started can be cancelled too
("Cancel leave"). "Change" opens the request form with the leave in it. Leave whose days or type change goes back for
approval when its type needs one, and the form says so before it's saved; a changed note alone doesn't. Leave that has
started is HR's to cancel, since that gives back days already taken. Approved leave that HR entered for someone who had
no account then is HR's to change: My leave says "Ask HR to change this" there.

## Pages

| Page | Who sees it | What it's for |
|---|---|---|
| My leave | everyone | the person's allowances, their next time off, a "Long weekend", their leave to come and waiting, "Off today"; "Request leave" (HR: "Record leave"), "Report sick", "Describe your leave" when AI is on |
| Team calendar | everyone | "Off today", "Off next week", and everyone's leave on a timeline by team, a month at a time; "Request leave" (HR: "Record leave") |
| Approvals | everyone; it lists what the person may decide | requests waiting, each with its days, its note and who else in the team is away then; "Approve", "Decline" and "Add a comment" |
| Reports | HR | each person's allowance and balance for a leave year, by team, and its CSV file |
| Settings | HR | leave types, approval, how many may be away, allowances, the leave year, blocked periods |

![The team calendar: who is off today and next week, and everyone's leave by team on a month's timeline](../images/products/leave-team-calendar.png)

- **My leave** starts with a card for each allowance: how many days are left, and how many are taken, planned and
  waiting. "How this comes about" leads to the person's page in People, which says where the allowance comes from. "Long
  weekend" suggests days of leave beside a public holiday that make a long time off; "Book these days" opens the request
  form with them.
- **The request form** asks for the leave type, the first and last day and how much of each: the whole day, the
  morning or the afternoon on a single day; from the morning or from midday on the first day, to the evening or to
  midday on the last. A note is optional, and colleagues can read it. Working days follow the person's own week and
  their location's public holidays. Vacation that falls only on days off, such as a weekend, is refused. When the
  person is planned on projects or has other leave then, the form names those days; that is a warning, not a refusal.
- **The team calendar** says who is off today, and under it who is off next week, each with the days, when somebody is.
  The week starts as in the country of your first location. Private leave shows as "Away" to everyone but the person and
  HR. Drawing on the timeline opens the request form: an employee draws on their own row, HR on anyone's. A click on
  one's own leave, for HR on anyone's, opens it to change; "All about this leave" there opens its details, where it
  can be cancelled or decided. A click on a person's name opens the person's details.
- **Approvals** in Leave lists Leave's requests. "Also away then" lists who else in the person's team is away, the
  whole team, sub-teams included. "Approvals" in the header, beside the bell, shows how many wait and lists those of
  every product; on a narrow screen, such as a phone, it's an icon with the count.
- **A leave's details**, and its own page that emails link to, show its times in Leave's time zone, the company's,
  whoever reads it.
- **A person's allowances** are on their page in People, under "Leave allowances": this leave year's and where it
  comes from (their location, or their own), and the next year's when it differs. HR can "Set their own", go "Back to
  the location's from next year", and "Add an adjustment" (days, a reason and the leave year). The person reads their
  own.

![Approvals: a request with its days, its note and who else in the team is away then](../images/products/leave-approvals.png)

## Settings

Leave's Settings are for HR and the organization's admins. Each section saves on its own.

- **Leave types.** Each type's name and color, what it counts against, and whether it needs approval, allows half days
  and is private (colleagues see only "Away"). "Archive" hides a type from new requests and keeps its leave; "Restore"
  brings it back. "Add a leave type" adds one. Managers can't see private leave, so HR alone approves a private type
  that needs approval. Turning "Needs approval" off leaves the requests already waiting: Settings says how many, and
  they stay waiting until they're approved or declined.
- **"Counts against"**, in a leave type's dialog, is the vacation allowance, another allowance that is there, "A new
  allowance of its own", or "No allowance". A new one asks for its days a year, which every location starts with, and
  whether what is left carries over. [What a change does](#changing-what-a-leave-type-counts-against) is said before
  it's saved.
- **Approval.** "HR approves after the manager": off, the manager's approval is enough. Turning it off sends the
  requests waiting for HR back to their managers, who approve them again. Approval steps set under Advanced are changed
  there.
- **Most of a team away at once.** The number of people of one team who may be away at the same time. As Leave sets
  it up, more gives a warning and doesn't refuse the request. If the rule was set under Advanced to refuse, for some
  leave types or all, the hint below the number says so. Empty means no limit.
- **Allowances.** Each location's allowance a year, for full-time work over a whole year. A change applies from the
  next leave year. A new location starts with the first location's allowance.
- **Leave year.** Its first month and "Full-time days a week" (someone who works fewer days gets that part of the
  allowances), one for all allowances. For each allowance, "Carry over what is left to the next year", at most how many
  days (empty: all that is left), and when carried-over days expire. Changing the first month asks first, since
  balances move to the new leave year at once. It can't change once days were carried over: Settings says for which
  allowance, and what to do.
- **Blocked periods.** Days when leave is refused, or allowed with a warning: for everyone or chosen teams and people,
  and for every leave type or chosen ones. Times are in the company's time zone. A day on which the company is closed
  belongs to the location instead: Locations → "Edit" → "Company days off and special hours" → "Add a day off". Then
  nobody needs leave for it.

## How allowances count

- **A person's allowance** is their location's allowance a year, unless HR set one of their own on their page.
- **A part year** is pro-rated from Joined and Left, by whole months.
- **Part-time** is pro-rated by working days a week: someone who works three days of a five-day week gets three fifths.
- **Changes apply from the next leave year.** A move to another location, or a new allowance for a location, doesn't
  change a balance in the middle of a year. When a location's allowance changed, the person's page shows the
  difference, and HR can "Give the difference now" as an adjustment.
- **Adjustments** add or take away days in one leave year, with a reason.
- **Carry-over** moves what is left into the new leave year, within the cap, until it expires. Somebody who
  took no leave at all has it too; somebody who left before the new leave year begins doesn't.

### More than one allowance

Leave starts with one allowance, the vacation's. A leave type can have its own, such as five days a year for Training:
open Settings → Leave types, press "Edit" and choose "Counts against" → "A new allowance of its own". Several types can
share an allowance, and each type counts against one at most.

An allowance of its own is counted as the vacation's is: from the same leave year, per location, pro-rated for
joining, leaving and part-time, with a person's own figure and adjustments. Nothing of it carries over unless you ask
for that. It is named after its leave type, and renamed with it; two allowances can't have the same name. Employees
see it as a card of its own on My leave, the request form says what is left of it, and Reports has a row and a "Type
of allowance" for each.

### Changing what a leave type counts against

A change applies at once and to the whole leave year: leave of that type booked or taken since the leave year's first
day, and in the years to come, counts against the new allowance and no longer against the old one. Earlier leave years
stay as they are, and so do the days carried over from them, also when such leave is changed later: of leave across
the turn of the year, each day counts by what holds for its year. Before it's saved, Settings says how many days of how
many people that is, and who then has more booked than there is. Their leave stays; HR can add an adjustment.

**Make the change once the new leave year has begun, not in late December.** It reaches back to the first day of the
current leave year, so in December it counts the whole year that is ending again.

- **The vacation allowance** always keeps at least one leave type.
- **Another allowance that loses its last leave type is deleted**, with its days per location, people's own figures and
  their adjustments and the days they carried over, also for earlier leave years. Settings says so first, and nothing
  is deleted without a yes. The leave itself stays. To stop using an allowance and keep its numbers, archive its leave
  type instead.
- **When leave is booked while you read the question**, nothing is changed, and Settings asks again with the new
  numbers.
- **Private leave** takes someone who may see it, such as HR: what the change does tells who was away. The leave years
  in which private leave counted against an allowance keep their numbers for the person and for those who may see it.
  **The years after them** depend on carry-over. Without it, they show as any allowance's do. With it, they stay hidden
  as well: how many days carry over depends on how much private leave there was, and that goes on from year to year.
  Turning carry-over off then takes someone who may see private leave too, and a year in which days carried over still
  count stays hidden. A grant added in Advanced that lasts from a year with private leave into later ones hides
  those for its person, also without carry-over.

## Notices and emails

Leave's notices appear in the bell, and by email when the server sends email. Each person chooses, kind by kind,
whether email is wanted: Notification settings, in the menu behind their initials at the top right.

| When | Who hears | What it says |
|---|---|---|
| leave is requested | the first stage's approvers; after the first stage, HR | "Anna asked for Vacation" |
| the manager approved the first stage | the person, and who asked for them | "Max approved the first stage of a Vacation request for Anna", "Waiting for: HR" |
| leave is approved or declined | the person, and who asked for them | "Vacation for Anna approved", "Vacation for Anna declined", with the approver's comment when there is one |
| leave is withdrawn or cancelled | the person, and the approvers while it waited | "Vacation for Anna withdrawn" |
| a request has waited more than three working days | its stage's approvers, once per stage | "A Vacation request from Anna is still waiting for you" |

Each notice names the leave's first and last day. Emails go out in the person's language, with times in their time
zone; the server needs email set up ([Email (SMTP)](../self-hosting.md#email-smtp)).

## Data out

- **"Subscribe"**, in the team calendar's toolbar, makes a private calendar address for Google Calendar, Outlook or
  another calendar app. Choose "Only my leave" or everyone's, and whether to "Show details": without them, each
  absence shows as "Busy". Whoever may enter leave for others can add that to their own with "Also leave I recorded for
  others". Copy the address at once: it's shown only once. Account settings → "Calendar feeds" lists your feeds, with
  "New address" and "Delete"; "Leave: Team calendar" there makes the same feed.
- **"Export CSV"**, in the team calendar's toolbar, saves the leave of the period shown as a file. Where the
  toolbar has no room for the two, they're in the "⋯" menu at its end, as on a phone.
- **"Export CSV"** on Reports saves the report.

## Describe it

When the organization's AI books from a sentence (Organization admin → AI, "Booking from a sentence"; see
[the AI guide](../ai.md#booking-from-a-sentence)), My leave shows "Describe your leave". Someone writes "I'm off Dec 23
– Jan 2" and presses "Go". The request form opens filled in, with a line saying what the AI understood. They check it
and press "Request leave"; nothing is sent before that.

An employee's draft is always their own leave, whoever it names. HR's draft may name someone else. A repeating draft
takes only its first dates, and the line says so.

## Known limits

- On a phone, the team calendar's timeline shows only about two days of a week at a time. Scroll sideways for the
  rest, or read "Off today" above it.
- There is one Leave per organization. Locations give different public holidays, weeks and allowances within it.
- Not in this version: uploading sick notes, monthly accrual, payroll export, notices in chat tools.
