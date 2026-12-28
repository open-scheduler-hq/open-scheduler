# Resource planning

Resource planning shows who works on which project, and how much. People and open roles are listed by team, and
planners allocate them to projects in hours a day. Projects have clients, dates and hour budgets. Each person's
utilization shows on their row and turns red above 100%. Approved leave from Leave and public holidays lower a
person's time on the same row.

This guide is for the admins who set Resource planning up and the planners who run it. Developers who want to build a
product of their own read [Writing a product plugin](../developers/products.md).

![The Schedule: people and open roles by team, their projects as bars, and each day's utilization, red above 100%](../images/products/planning-schedule-light.png)

- [Adding Resource planning](#adding-resource-planning)
- [People](#people)
- [Hours a day](#hours-a-day)
- [Roles](#roles)
- [Everyday use](#everyday-use)
- [Pages](#pages)
- [How hours count](#how-hours-count)
- [Settings](#settings)
- [Notices and emails](#notices-and-emails)
- [Data out](#data-out)
- [AI](#ai)
- [Known limits](#known-limits)

## Adding Resource planning

An organization's admin adds Resource planning in one of two places:

- **At the first run.** After you create your account, "Set up your organization" asks for your company (country and
  region, time zone, language), then lists the products. Press "Add" under Resource planning.
- **Later.** Open **Products** in the sidebar (Admin → Products) and press "Add" under Resource planning.

It asks two questions:

| Question | Default | What it sets |
|---|---|---|
| Teams | Engineering, Sales, Design | the teams the plan groups people by, one per line; you can add more later |
| First project | none | a project to start with; optional |

It doesn't ask for working hours: each person's hours a day come from their working week
([Hours a day](#hours-a-day)), and the plan's working day is the first location's.

When you press "Add", Resource planning makes its pages and roles, adds the teams to People's Team list, and puts
everyone in People on the plan, grouped by team, with a group "Open roles" for places no person holds yet. Everyone in
the organization becomes a Team member. At the first run, the next step is People.

**Added to an organization that has Leave**, the plan starts with the people already in People, and their approved
leave shows on their rows.

Under Admin → Products you can also switch it off ("Switch off" hides its pages from everyone and keeps its data;
"Switch on" brings them back) or delete it ("Delete the product's data", after you type its name). Deleting removes
its workspace with the projects, the clients and all allocations. People, the open roles and the roles stay, and you
can add it again.

## People

The plan holds everyone in the organization's **People**, one staff list that Resource planning and Leave share. Open
it from the sidebar.

- **Add people** one at a time ("Add a person"), or press "Import CSV" to bring in a staff list: a file with a header
  row, commas or semicolons, at most 5,000 people, Name and Email required. People are matched by their Email, so you
  can import an updated file again later.
- **Fields the plan uses.** **Team** places a person on the Schedule. **Job role** and **Skills** filter the
  Schedule, and Reports group utilization by job role. **Location** gives their public holidays and working week, and
  filters the Schedule.
- **Teams, job roles and skills** are lists you keep under People → "Teams, job roles and skills".
- **Working weeks.** A person works their location's week unless their page in People gives them a "Working week" of
  their own ("Change the week"), as a part-timer has. Planners don't change working weeks, since they change leave
  allowances too: HR and the organization's admins do.
- **Accounts.** A person is linked to an account when the account is a member of the organization, its email is
  verified, and it equals the person's Email. Until someone is linked, My schedule has nothing for them and they get
  no notices. Invite people from People: tick them and press "Invite". [The Leave guide](leave.md#people) says more
  about People, linking and inviting.

## Hours a day

Allocations are in hours a day, or in percent of a person's day.

- **A person's day** is their own working day: the length most of their working days have in the week in force today,
  the longer one on a tie. Someone who works their location's week has the location's; someone with a working week of
  their own has theirs. A week of Monday to Thursday, 8 hours, and Friday, 4 hours, makes an 8-hour day.
- **It follows their week.** Their hours a day are set when they're added or imported, when their working week
  changes, when they move to another location, when their location's week changes, and when Resource planning is
  added. A daily check catches what changed elsewhere, such as a new week that starts on a later date.
- **Budgets are counted again from today.** The projects they're on count the days from today at the new hours; days
  already counted keep the hours they were counted at. A change to their location's holidays or days off counts them
  again the same way.
- **Their page in People** shows them under "Working week", such as "Hours a day: 8".
- **Set by hand.** A person whose capacity an admin changed under Advanced keeps it; Resource planning leaves it
  alone.
- **Open roles** work the plan's day: the first location's working day, which Settings shows. An open role counts
  against a budget as a full-time person would. The plan's day follows the first location: a change to its week,
  holidays or days off changes it, and budgets count the open roles' days from today at the new hours. Deleting the
  first location moves the open roles to the next one.

The allocation form shows the person's hours a day, and in percent what the hours make ("= 50% of 8 h a day").

## Roles

| Role | Who has it | What it allows |
|---|---|---|
| Team member | everyone in the organization, from the moment the product is added; invited people too | the whole plan, their own schedule, the projects |
| Planner | those you give it | allocating anyone, adding and changing projects, budgets, clients and open roles, swapping people in, Reports and Settings; across the organization: Team, Job role and Skills in People |
| Organization admins | the organization's admins | everything |

The whole plan is open: every team member sees everyone's allocations.

**Giving someone Planner.** Planner has two parts. Open Organization admin → Assignments and press "Add an
assignment":

1. Role **Planner**, Who: the member or a group, Where: **Planning**. Press "Add".
2. Again with **Planner (organization-wide)** and Where: **Whole organization**.

The first part is the planner's work on the plan. The second lets them keep people's teams, job roles and skills up
to date. Every organization has a preset role named Planner too, so in English the product's is called "Planner
(Resource planning)": choose that one.

## Everyday use

1. **A planner adds a project.** On Projects, "New project": its name, client, status (tentative, active or done),
   first and last day, budget in hours and color. "Add the project". A client the plan doesn't have yet: choose "New
   client…" at the end of the list and enter its name; it's added with the project. "Edit" on a project's page changes
   any of it.
2. **They allocate people.** On the Schedule, they draw on a person's row over the days, or choose "New allocation"
   beside the title and then the person and the days. The dialog asks for the project, the first and last day, how much
   (hours a day, or percent of the person's day), whether it's tentative, and a note. As it's filled in, it shows how
   many hours the project's budget counts and warns of anything wrong, such as over 100% or the person being away.
   "Allocate". A project's page has "New allocation" too, with that project chosen, and so do the details that a
   person's name on the Schedule opens, with that person.

   One click on a bar, or a tap on a phone, opens the allocation to change it: the person, the project, the days, the
   hours, whether it's tentative, and the note. "Save changes"; "Remove allocation" asks first. Bars also move and
   stretch on the timeline. An allocation of several people, or one that repeats, opens in the timeline's own form.
   A person's name, in the first column, opens the person's details.
3. **Open roles hold a place.** "Add an open role", beside the title, asks for its name and makes a row such as "Senior
   developer", which is allocated like a person. The open roles are listed below the Schedule, to rename and remove them.
4. **A person is swapped in.** "Swap in a person" on an open role moves its allocations to the person chosen: all of
   them from today, or those in a period. A click on one of the role's bars leads there too. The dialog says first what
   moves, what is split at the period's edges and what stays with the open role. "Swap".
5. **Over-allocation shows.** A person's utilization row turns red above 100%. Over 100% is a warning, never a
   refusal: the planner decides. Planned over someone's leave, the warning says who is away and on which days.
6. **The project's page** shows the hours planned against the budget, who's on it, and the hours by week.

A team member sees the plan and their own My schedule, and can't allocate.

## Pages

| Page | Who sees it | What it's for |
|---|---|---|
| Schedule | everyone | people and open roles by team, their allocations and utilization; planners draw to allocate, or choose "New allocation" |
| My schedule | everyone | this week and next, and the weeks before and after: each day's projects and hours |
| Projects | everyone; planners change them | the projects with client, status, dates, budget and hours planned; "New project"; each project's page |
| Reports | planners | utilization per person, team and job role, as a table and a heatmap; planned hours per project and client |
| Settings | planners | clients and the default allocation |

- **The Schedule** filters by team, job role, skills and project in the timeline's filter, and by client and location
  above it. Open roles have no team, job role, skills or location, so they hide while such a filter is set. The
  utilization row shows each day's share of the person's working time; approved leave and public holidays aren't
  working time.
- **My schedule** shows each allocation's hours that day: its share of the person's day times that day's working
  hours, so 6 h a day of an 8-hour day shows 3 h on a 4-hour Friday. A day the Schedule's row shows over 100% says so
  in words, such as "10 h of 8 h: too much". Days off say "Day off"; a day away says "Away" and lists its projects
  without hours. "Earlier" and "Later" go two weeks back and on, "This week" comes back. When nothing is planned in the
  two weeks shown, a line says what comes next: "Next: Website relaunch, from Monday, March 8."
- **A project's page** shows its client, status, days, budget used and left, "Who's on it" with their allocations,
  and "Hours by week". Planners plan someone on it with "New allocation", and edit and archive it there. An archived
  project says "Archived" as its status, takes no new allocations and keeps its old ones. An allocation's own page shows
  its times in the plan's time zone, whoever reads it.
- **Reports** cover this or the last month or quarter, this year, the next month or quarter, or any dates you choose, at
  most 400 days. They count by week up to a quarter and by month beyond. A team's or job role's utilization is its
  people's planned time over their working time. Open roles aren't anyone's time, so they aren't in utilization.

![A project's page: the budget used and left, who's on it, and the hours planned by week](../images/products/planning-project.png)

![Reports: utilization per person as a table and a heatmap by week](../images/products/planning-reports.png)

## How hours count

- **Budgets and planned hours** count each working day of the person's calendar at the allocation's hours a day. A
  shorter day counts its share: 4 h a day on a 4-hour Friday of an 8-hour week counts 2 hours. Public holidays count
  nothing. Leave isn't taken off, and the pages say so.
- **Utilization** counts approved leave and public holidays as time away, so a person on leave has less time that
  week.
- **Tentative** allocations count like confirmed ones and show hatched; Reports give their share in a column of its
  own.

## Settings

Settings are for planners.

- **Clients.** Each client's name and color. A client's name groups its projects in the Schedule's filters, and a
  new project of the client starts in its color; existing projects keep theirs. Deleting a client leaves its projects
  without one.
- **Default allocation.** The hours a day a new project's allocations take unless the planner enters others: 4 at
  first. It applies to projects made from then on; existing projects keep theirs.
- **The working day** shows read-only: "A working day here has 8 hours", from the first location's working week. It's
  changed under Locations.

## Notices and emails

A person with an account hears when someone else plans them. "You're planned on Website relaunch" goes to the bell and
by email; "Anna’s allocation on Website relaunch changed" and "… was removed" go to the bell only, unless the person
asks for email too. Who made the allocation hears of another planner's change too.
Each person chooses under Notification settings, in the menu behind their initials at the top right.

## Data out

- **"Subscribe"**, in the Schedule's toolbar, makes a private calendar address for a calendar app: "Only my
  allocations" or everyone's, and whether to "Show details" (without them, each allocation shows as "Busy"). A planner's
  own feed has only what they are planned for, unless they tick "Also allocations I entered for others". Copy the
  address at once: it's shown only once. Account settings → "Calendar feeds" lists your feeds, and makes the
  Schedule's there too.
- **"Subscribe", on My schedule**, does the same for your own allocations. "Show details" is ticked there, since you see
  nothing in the feed that you don't know already; it isn't once you tick "Also allocations I entered for others". With
  the address, it says where to paste it in Google Calendar, Outlook and Apple Calendar.
- **"Export CSV"**, in the Schedule's toolbar, saves the allocations of the period shown. Where the toolbar has no
  room for the two, they're in the "⋯" menu at its end; on a phone the whole toolbar is behind that button.
- **Reports** save each table as a file: "Utilization as CSV", "Projects as CSV", "Clients as CSV".

## AI

Resource planning has no "Describe it" field. An assistant connected over [MCP](../ai.md#connecting-an-assistant-mcp)
reads the plan with the person's own permissions.

## Known limits

- "My bookings", in the menu behind a person's initials, uses a general word. It lists their allocations, with an
  assistant's proposals when there are any; My schedule is the plan's own view of the same.
- A person's hours a day have no history. When they change, planned hours that are worked out as they're read use the
  new hours for every week, past ones too: a project without a budget, and a budgeted project's people's rows, for the
  weeks before the change. A budget's total keeps the hours as they were counted then, so for those weeks the two can
  differ. A working week that starts later counts at the person's present hours a day until it starts.
- On a phone, the Schedule's timeline shows only about two days of a week at a time. Scroll sideways for the rest, or
  use My schedule.
- Not in this version: rates, costs and scenarios; time tracking.
