# Gantt plans

Gantt plans holds project plans: tasks with dates, links between them, milestones, progress and the critical path. Move
one task, and the tasks linked to it move too. Each plan is open to everyone in the organization or only to the people
you choose, and colleagues see each change as it happens.

This guide is for the admins who set Gantt plans up and the people who plan with it. Developers who want to build a
product of their own read [Writing a product plugin](../developers/products.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/products/gantt-chart-dark.png">
  <img alt="A plan's chart: its tasks in groups on the left, their bars with links on the right, the critical path in red, and a marked period behind the bars" src="../images/products/gantt-chart-light.png">
</picture>

- [Adding Gantt plans](#adding-gantt-plans)
- [Who may do what](#who-may-do-what)
- [Making a plan](#making-a-plan)
- [Finding your way in a plan](#finding-your-way-in-a-plan)
- [Tasks and groups](#tasks-and-groups)
- [Links](#links)
- [Why a task is where it is](#why-a-task-is-where-it-is)
- [Critical path](#critical-path)
- [Tasks without a date, and parked tasks](#tasks-without-a-date-and-parked-tasks)
- [Marked periods](#marked-periods)
- [Your own fields, statuses and words](#your-own-fields-statuses-and-words)
- [Filters and views](#filters-and-views)
- [Copy and paste](#copy-and-paste)
- [Templates and copies](#templates-and-copies)
- [Working together and undo](#working-together-and-undo)
- [Archive and delete](#archive-and-delete)
- [Keyboard](#keyboard)
- [Phone](#phone)
- [Limits](#limits)

## Adding Gantt plans

An organization's admin adds Gantt plans at the first run, under "Set up your organization", or later under **Products**
(Admin → Products): press "Add" under Gantt plans. It asks two questions, and both can stay as they are:

- **First plan**: its name. Without a name there is no first plan, unless you choose a template.
- **Template for the first plan**: what it starts with (see [Making a plan](#making-a-plan)).

The first plan starts today and is open to everyone. The sample organization ("Try it with sample data") has two plans:
"Website relaunch", which is under way, and "Trade fair", planned back from its last day.

Everyone in the organization becomes a Member, invited people too. The sidebar gets the page **Plans** and, for those
who may make plans, **Templates**.

Under Admin → Products you can also switch Gantt plans off, which hides its pages and keeps its data, or delete it with
"Delete the product's data", after you type its name. Deleting removes every plan.

## Who may do what

| Role | Who has it | What it allows |
|---|---|---|
| Member | everyone in the organization | seeing every open plan |
| Planner | those you give it | also making plans, and the page Templates |
| Organization admins | the organization's admins | everything, restricted plans too |

To make someone a planner, open Organization admin → Assignments, press "Add an assignment", and choose the role
**Planner (Gantt plans)**, the person or a group, and **Gantt plans** as where it applies.

Each plan also has its own list of people, under "⋯" → "People":

| In the plan | May |
|---|---|
| Manager | do what an editor may; change the plan's settings, dates and people; archive and delete it |
| Editor | change tasks, links, marked periods and shared views; paste; undo |
| Viewer | read the plan, copy from it, and have views of their own |

Whoever makes a plan owns it. The owner is always one of its managers, and a plan always keeps at least one. Anyone in
People who has an account can be added, and needs no role for it.

"Everyone in the organization" sees an open plan. A plan for "Only the people listed in the plan" doesn't exist for
anyone else: it isn't in their list, and its address tells them nothing.

## Making a plan

Planners press "New plan" on Plans.

- **Begin with** an empty plan, one of the four templates that come with the product (Client project, Construction,
  Event, Product launch), or one [from your organization](#templates-and-copies). A template brings tasks with links,
  fields, statuses, words of its own and views; change all of it as you like.
- **Counted in** days, or in times of day for plans by the hour, such as the run of an event. This can't be changed
  later.
- **Planned** forward from its start, or back from its end: then each task is as late as the end and its links allow.
- **Start**, or the last day of a plan planned back. A plan in times also asks for the time and the time zone.
- **Who may see it.**

A template has settled already what the plan is counted in and how it is planned.

Plans shows each plan's owner, dates, next milestone, how many tasks are late and how much is done. "Edit" there, or
under the plan's "⋯", changes the name, description, color, owner and who may see it, and also where the plan runs from:
its start or end, and the direction. The tasks then move with it.

## Finding your way in a plan

A plan has three pages. The **Chart** has a table of the tasks on the left and their bars on the right. The **List** has
the same tasks without bars. The **History** lists every change by day, with who made it; choose a task to see only its
changes. It keeps 180 days, and always at least the last 200 changes.

All buttons are in one line over the plan:

- "Today", and two arrows to go almost a screen back or forward, also beyond the plan; the dates in view, and the zoom
- "View" and "Filter" (see [Filters and views](#filters-and-views))
- "Critical path", in a wide window; in a narrower one it's in the menu "View"
- the three pages, Undo and Redo
- "⋯" with the rest: pasting, marked periods, people, settings, templates and copies, archiving and deleting

Beside the plan's name are its dates, its progress and its [totals](#your-own-fields-statuses-and-words).

## Tasks and groups

**Add a task** with "Add task", or type a name into the last row of the chart. You can also draw on that row, and the
task gets those dates. Without them it is one day long (5 minutes in a plan of times).

**Change a task** in its dialog: click its name in the List, or press Enter on its bar. Or type into a cell of the
chart's table. With the mouse:

- **Drag a bar** to move the task. It moves by days, or by 5 minutes in a plan of times, and by longer steps when you
  are zoomed out.
- **Pull either end** to make it longer or shorter. Where a bar is too short for that, zoom in first.
- **Drag a row** to another place, or into another task. "Place in the plan" in the dialog does the same with buttons.

A task that gets tasks inside it is a **group**. It takes its dates and progress from them. Dragging a group moves the
tasks in it, but not those that are fixed or have started; those held by a link in the group follow their link.

**Durations are calendar days.** Five days from a Friday end on a Tuesday: weekends and holidays count. In the table,
type them as you'd say them: "5", "2 weeks", "1 week 2 days"; in a plan of times "3" for three hours, "1:30" or "90
min".

A **milestone** is a single moment, such as an approval. Tick "Milestone" in the dialog. In a plan of days it stands at
the end of its day; "Stands at" moves it to the start, as for a kick-off.

**Progress** is 0 to 100 percent. It and the status go together: what is done is at 100 percent, and the other way
round. A milestone is at 0 or 100.

**A row's menu** has what else you can do with a task: edit it, add one below it or in it, copy it, paste below it,
duplicate it, park it, delete it. On the chart, right-click the row or the bar; in the List, use the "⋯" at the end of
the row. To copy, park or delete several tasks at once, choose their rows on the chart first (Ctrl+click, Cmd on a Mac).
Rows that are folded away don't count as chosen.

**Duplicate** makes a second task like it, right after it, under a name that you give it. A group is duplicated with
everything in it and the links between those tasks. Nothing in the copy is done yet.

**Delete** takes the tasks in a group along, and asks first. The line that says what was deleted has an "Undo" until
somebody changes the plan again. After that, "Undo" over the plan still takes back what you did.

## Links

A link says that one task can't be earlier than another allows. There are four kinds: finish to start, start to start,
finish to finish and start to finish. A link can have a **lag**, in days or hours; a negative one lets the two overlap.

- **On the chart**, pull a link from one end of a bar to another bar.
- **In the dialog**, type a part of the other task's name into "Add task before" or "Add task after" and choose it.
  There you also change a link's kind and lag, or remove it.

A link into a group is finish to start or start to start, one out of a group finish to start or finish to finish, and
between two groups only finish to start works. A task can't be linked to its own group, and links can't form a circle.

## Why a task is where it is

Rest the pointer on a bar, or open the task. It says what holds it, for example:

- "Starts where the plan starts."
- "Starts on Mar 12, 2027 because “Foundation” ends on Mar 11, 2027."
- "Not before Mar 20, 2027, as set here."

Without anything else, a task starts as early as the plan and its links allow. In the dialog you can set:

- **Not before** (**Not after** in a plan planned back). Dragging a bar sets it, too. If you drop a bar where its links
  don't allow it, it goes as close as it can and says which task holds it. "Clear" takes the date away again.
- **Fixed.** The task keeps its start, whatever its links say.
- **Deadline.** It never moves anything. A task that ends after it is marked "Late" until it's finished.

A task that has started keeps its start, and a finished one stays where it is. Where a fixed or started task stands
earlier than a link asks, nothing is moved, and the link is marked "The dates don't keep this link."

What is over but not finished is marked "Late" as well, with or without a deadline. A group is marked only by its own
deadline.

## Critical path

"Critical path" colors the tasks and links that can't slip without moving the plan's end (in a plan planned back, its
start). The List marks these tasks "Critical". Finished tasks are never critical.

The column "Slack" says how far every other task can slip. Add it under "View" → "Columns…".

## Tasks without a date, and parked tasks

**No date yet.** Tick "No date yet" when you add a task whose date you don't know. It is in the plan, but doesn't count
in the dates and links. "Without a date", beside or over the plan, names such tasks. "Give it a date" opens one at its
start; you can also draw its dates on its row in the chart. Once it has dates, no button takes them away again.

**Parked.** Park a task to see what happens if you skip it: "Park" in its menu, or the box "Parked" in its dialog. It
stays in the plan, in grey, but doesn't count in the dates and links. A line says what that did, for example "Parked
“Paint”. The plan now ends on May 12, 2027, 5 days earlier.", with an "Undo". "Bring back" in the menu ends it.

Parking a group parks all that is in it, and bringing it back brings all of that back. Beside the plan's dates you read
how many tasks are parked; press it to see only those.

## Marked periods

Mark what everyone should have in mind, such as a trade fair or weeks in which a site is closed: "⋯" → "Marked periods".
A period has a name, a first and a last day (in a plan of times, two moments), and a color of its own or the chart's. It
is drawn behind the bars and named in a line over the List. It moves no tasks.

## Your own fields, statuses and words

"⋯" → "Plan settings" is for the plan's managers. It has three parts, saved together, and one "Undo" takes them back.

- **Fields** are what tasks have besides their dates: a text, a number, a date, yes or no, or a choice from a list. Each
  is in the task's dialog and a column in the table, and you can filter, sort and group by it, and color by one with
  a single choice. A number field can have a total: the sum, the average, the lowest or the highest of a group's tasks,
  shown at the group and, for the whole plan, over it.
- **Statuses** have a name and a color, and count as "To do", "In progress" or "Done". At least one counts as "To do"
  and one as "Done".
- **Words** are what this plan calls a task, a group and a milestone, such as "work package", "phase" and "gate".
  Buttons and messages use them. Write them as in the middle of a sentence. An empty field keeps our word.

Before a change takes anything away, such as a field with its values, a question says how many tasks that is. For a
status that is in use, it asks which one takes its place.

## Filters and views

![A plan filtered and colored: only the tasks that match show, with the groups above them in grey, and a legend under the plan says what the colors mean](../images/products/gantt-view.png)

**Filter** finds tasks. Type a part of a name, or press "Add a condition" and choose a column, a comparison and a value,
for example "Status is In progress". It applies as you type, and the button says how many conditions are on. The groups
above a task that is found stay, in grey. "Show all tasks" ends it.

Nothing happens unseen to what is hidden: a question or a line over the plan says how many hidden tasks a change also
deletes, parks or moves, and names a task that you add and that the filter then hides.

**View** has what else there is to choose:

- **Columns…**: which there are, and in which order. Pull a column's edge in the chart to make it wider.
- **Sorting and grouping…**: up to three columns to sort by, within each group; or headings by status, by a field of the
  plan, by what is critical or by what is late.
- **Color by…**: the status, the critical path, or a field with choices. What the colors mean stands under the plan.

While a plan is filtered, sorted or grouped, its rows can't be dragged to another place. Bars still can. A task keeps
the number it has in the plan.

**Save as…** keeps all of this, with the zoom, under a name: for yourself, or shared with everybody who can see the
plan. Editors and managers can share, and each of them can change or delete a shared view; it stays shared. Choose a
view in the same menu; "All tasks" is the plan as it is.

What you change in a view shows at once, only to you, and a dot on the button says that it isn't saved. "Save changes"
saves it, "Discard changes" goes back. Your browser remembers, for each plan, the view you chose and what you changed in
it.

## Copy and paste

![The dialog for pasting: the tasks as they will be, and below them what can't be taken over, with the reason](../images/products/gantt-paste.png)

**Copy** with Ctrl+C (Cmd+C on a Mac), or "Copy" in a row's menu. With the focus on a task's number, name or bar you
copy the task, and a group with everything in it; on any other cell, what that cell says.

**Paste** with Ctrl+V. "Paste below…" in a row's menu and "Paste tasks…" under the plan's "⋯" open a field to paste
into; that is the way on a phone. You can paste rows from Excel, Google Sheets, LibreOffice or another plan. A dialog
shows the tasks as they will be, and nothing is saved before you press "Add". One "Undo" takes all of them back.

- **The first line** can name the columns, in English or German: Task, Start, End, Duration, Status, or a field of the
  plan. Without such a line, the cells are taken in the order of the columns you see.
- **Spaces before a name** put a task into the one above. What Excel's indent button does is only a format and doesn't
  come along: put spaces before the names there, or sort the tasks into groups here.
- **What can't be read** is listed with its row and the reason. That cell stays empty; the task is added all the same.
- Where a date or a number can mean two things, such as 3/4/2027 or 1.200, you choose which.
- **Dates before the plan starts** can't hold, unless the task has started or is finished: it will stand at the plan's
  start. The dialog says so and shows both dates. To bring a running project, a manager sets an earlier start under "⋯"
  → "Edit", before pasting or after it. In a plan planned back, the same goes for dates after its end.

**From another plan**, the links between the copied tasks come along, and so do notes, colors and progress. Statuses and
fields are found by their names; what this plan doesn't have is listed.

**Into cells.** With the focus on a cell of any column but the name, pasted values go down the rows from there and to
the right. The dialog shows what each cell says now and what it will say. An empty cell in what you copied changes
nothing. A single value goes into the cell at once.

**To a spreadsheet**, dates and numbers go as your language writes them: 2027-03-01 and 1200.5 in English, 01.03.2027
and 1200,5 in German. A spreadsheet in another language may take them for text; switch this page to its language first.

## Templates and copies

**Save as a template**, under a plan's "⋯", is for its managers who may make plans. The template keeps the tasks with
their dates and links, the marked periods, the values of your fields, the settings and the shared views. Progress,
people and history stay out, and so do notes, unless you choose them. Every task is back at the first "To do" status.
Everyone who may make plans can use it, and so can see what is in it, even if they can't open the plan it came from.

**Templates**, in the sidebar, lists your organization's own and those that come with the product. There you start a
plan from one, and rename or delete your own. Plans made from a template don't change with it.

**Copy plan**, also under "⋯", makes a second plan with everything but the progress, people and history, with a start
that you choose. There too every task is back at the first "To do" status. Everyone who may make plans can copy a plan
that they see.

## Working together and undo

Several people can work in one plan. Each sees the others' changes without reloading.

- **The same task.** If somebody else changed a task while you had it open, saving tells you what it is like now. Save
  again to put your change over it. If they deleted it, the dialog says so, and what you typed stays there to copy.
- **No connection.** Your change is kept, and saved once the connection is back. The page says so; keep its tab open
  until then.
- **Undo and Redo** take back your own changes, one by one, never those of others: changes of tasks, links, marked
  periods, the plan's dates and its settings. If somebody else has changed the same thing since, the undo changes
  nothing and says who it was. It is the same when fields or statuses that it needs are gone or changed, or when you
  turned the plan (from its start, or back from its end) and somebody else has given a task a date since. "Skip this
  change" leaves that one as it is, and you can go further back.

Undo doesn't bring back a deleted plan, view or template, nor a plan's former name or people.

## Archive and delete

Managers find both under "⋯".

- **Archive** stops changes to the plan. Tick "Archived plans" on Plans to see it again; "Bring back" opens it. You can
  still copy from it and save it as a template.
- **Delete** removes the plan with its tasks and history. This can't be undone.

## Keyboard

Everything above works without a mouse. In a dialog, Tab goes from field to field. On the chart:

| Key | Does |
|---|---|
| Arrows | go from cell to cell and bar to bar |
| Enter | on a bar, opens the task; on a cell, types into it, as F2 does |
| a letter or digit | on a cell: writes into it, in place of what is there |
| Space | folds a group |
| Alt+← or → | moves a task by a day (by 5 minutes in a plan of times) |
| Alt+Shift+arrows | moves its row: right puts it into the task above, left takes it out |
| Delete | deletes the task, or the chosen ones |
| Ctrl+C and Ctrl+V | copy and paste |
| Ctrl+Z and Ctrl+Shift+Z | undo and redo, on every page of the plan |
| Shift+F10, or the menu key | opens the row's menu |
| Escape | gives up a drag |

On a Mac, press Cmd instead of Ctrl.

## Phone

A plan opens on its **List**. Tap a task to read, change, move or delete it; the "⋯" in its row opens its menu. "Add
task", "View" and "Filter" work as on a desktop. The chart is a tap away, to look at and scroll; hold a finger on a bar
there to open its menu. Dragging needs a wider screen.

## Limits

- A plan holds at most 5,000 tasks, 10,000 links, 200 marked periods, 50 fields and 30 statuses. It has at most 100
  shared views, and each person at most 100 of their own in it. An organization has at most 200 templates.
- One paste takes at most 2,000 rows, or 2,000 changes of cells: a row with both a new date and another new value counts
  twice. What is left over is listed with the task to go on from.
- Dates run from 1970 to 2199, times in steps of 5 minutes.
- In the List, a long plan shows 200 tasks at first; "Show more" shows the next.
- In a plan of times, a task inside the hour that the clocks repeat in autumn is drawn without length.
- There is one Gantt plans per organization, with as many plans as you like.
- Not in this version: durations in working days, assigning people and things, comparing with an earlier state of the
  plan (baselines), one view of several plans, notices and emails about tasks, calendar feeds, CSV, printing, and AI.
