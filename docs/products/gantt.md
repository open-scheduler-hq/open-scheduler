# Gantt plans

Gantt plans holds project plans: tasks with dates, links between them, milestones, progress and the critical path. Move
one task and the tasks linked to it move with it. Each plan is open to everyone in the organization or only to the
people you choose, and colleagues see each change as it happens.

This guide is for the admins who set Gantt plans up and the people who plan with it. Developers who want to build a
product of their own read [Writing a product plugin](../developers/products.md).

- [Adding Gantt plans](#adding-gantt-plans)
- [Who may do what](#who-may-do-what)
- [Making a plan](#making-a-plan)
- [Tasks and groups](#tasks-and-groups)
- [Links](#links)
- [Why a task is where it is](#why-a-task-is-where-it-is)
- [Not before, fixed and deadline](#not-before-fixed-and-deadline)
- [Critical path](#critical-path)
- [Tasks without a date](#tasks-without-a-date)
- [Working together and undo](#working-together-and-undo)
- [History](#history)
- [Archive and delete](#archive-and-delete)
- [Keyboard](#keyboard)
- [Phone](#phone)
- [Limits](#limits)

## Adding Gantt plans

An organization's admin adds Gantt plans at the first run, under "Set up your organization", or later under
**Products** (Admin → Products): press "Add" under Gantt plans.

It asks one question, "First plan": a name, or nothing. A plan made here counts in days, starts today and is open to
everyone.

The sample organization ("Try it with sample data") has two plans: "Website relaunch", which is under way, and "Trade
fair", planned back from its last day.

Everyone in People is part of the product, and everyone in the organization becomes a Member, invited people too. The
sidebar gets the page **Plans**.

Under Admin → Products you can also switch it off, which hides its pages and keeps its data, or delete it with "Delete
the product's data", after you type its name. Deleting removes every plan.

## Who may do what

| Role | Who has it | What it allows |
|---|---|---|
| Member | everyone in the organization | seeing every open plan |
| Planner | those you give it | also making plans |
| Organization admins | the organization's admins | everything, restricted plans too |

To make someone a planner, open Organization admin → Assignments, press "Add an assignment", and choose the role
**Planner (Gantt plans)**, the person or a group, and **Gantt plans** as where it applies.

Each plan has its own list of people, under "⋯" → "People":

| In the plan | May |
|---|---|
| Manager | change tasks and links; change the plan itself (see [Making a plan](#making-a-plan)); manage its people; archive and delete it |
| Editor | change tasks and links |
| Viewer | read the plan |

Whoever makes a plan owns it. The owner is always one of its managers, and a plan always keeps at least one manager.
Anyone in People who has an account can be added. Nobody needs to be a planner to be a manager or editor of a plan.

A plan is seen by "Everyone in the organization" or by "Only the people listed in the plan". A restricted plan doesn't
exist for anyone else: it isn't in their list, and its address tells them nothing.

## Making a plan

Planners press "New plan" on Plans. The dialog asks for:

- **Name.**
- **Counted in.** "Days", or "Times of day" for plans by the hour, such as the run of an event. This can't be changed
  later.
- **Planned.** "Forward from its start", or "Back from its end".
- **Time zone**, for times of day.
- **Start**, or **Last day** (or **End**) for a plan planned back.
- **Who may see it.**

The new plan opens at once. A plan of days uses the organization's time zone.

The list shows each plan's name, owner, dates, next milestone, how many tasks are late and how much is done. "Search
plans" finds one. "Edit" changes a plan's name, description, color, owner and who may see it, and also where it runs
from: its start or last day, and whether it is planned forward or back. The tasks then move with it.

A plan has three views: **Chart**, **List** and **History**. The chart has a table of the tasks on the left and their
bars on the right. All buttons are in one line over it: "Today", two arrows for earlier and later, the months (or, by
hours, the days) you see, the zoom (days to years, or hours to months) and "Critical path"; at the line's end the three
views, Undo, Redo and "⋯" with what else there is for the plan. The arrows go almost a screen back or forward, also to
dates before and after the plan; "Today" shows today again. The arrow before the plan's name leads back to all plans.

## Tasks and groups

**Add a task** with "Add task", or type a name into the last row of the chart. A new task is one day long (5 minutes in
a plan of times). You can also draw on the row below the last task to make a task with those
dates.

**Change a task** in its dialog: a click on its name in the List, or Enter on its bar. Or type into a cell of the
chart's table. On the chart:

- **Drag a bar** to move it: by days, or by 5 minutes in a plan of times. Zoomed out, the steps are longer. At "Years" they
  are weeks; in a plan of times they are an hour at "Days", two hours at "Weeks" and a day at "Months". What starts at
  8:30 still does on its new day.
- **Pull either end** to make it longer or shorter. A bar too short for that on the screen only moves: zoom in first.
- **Drag a row** to another place, or into another task. In the dialog, "Place in the plan" does the same with "Move
  up", "Move down", "Move into the task above" and "Move out of the group".

A task that gets tasks inside it is a **group**. A group takes its dates and progress from its tasks. Dragging a group
moves the tasks in it that aren't fixed, haven't started and aren't held by a link from inside the group.

**Durations are calendar days.** Five days from a Friday end on a Tuesday: weekends and holidays count. In the chart's
table, type them as you'd say them: "5", "2 weeks", "1 week 2 days". In a plan of times: "3" for three hours, "1:30",
"90 min". The dialog takes a number.

A **milestone** is a single moment. Tick "Milestone" in the dialog. In a plan of days it stands at the end of its day;
"Stands at" moves it to the start, as for a kick-off.

**Progress** is 0 to 100 percent, and the status is "To do", "In progress" or "Done". The two stay in step. A
milestone is 0 or 100.

**Parked** keeps a task in the plan but leaves it out of the dates and links, until you untick it. Use it to see what
happens if you skip something.

**Delete** a task with "Delete task" in its dialog, or the Delete key on the chart. A notice offers "Undo" until the
next change. Deleting a group asks first, and takes the tasks in it.

## Links

A link says that one task can't be earlier than another allows. There are four kinds: finish to start, start to start,
finish to finish and start to finish. A link can have a **lag**, in days or hours; a negative lag lets the two overlap.

- **On the chart**, pull a link from one end of a bar to another bar.
- **In the dialog**, type a part of the other task's name into "Add a task before" or "Add a task after" and choose it.

The dialog lists the task's links. There you can change a link's kind and lag, or remove it.

A task may start later than its links ask, never earlier, unless it is fixed or has started. Then the link is marked
"The dates don't keep this link", and nothing is moved.

A link into a group is finish to start or start to start. A link out of a group is finish to start or finish to finish.
Between two groups only finish to start works. A task can't be linked to its own group, and links can't form a circle.

## Why a task is where it is

Rest the pointer on a bar, or open the task. It says what holds it, for example:

- "Starts where the plan starts."
- "Starts on 12 March because “Foundation” ends on 11 March."
- "Not before 20 March, as set on the task."
- "Fixed: links don't move it."
- "It has started, so its start stays."

A plan planned back is the mirror: each task is as late as the plan's end and its links allow, and the sentences speak
of its end.

## Not before, fixed and deadline

- **Not before** (in a plan planned back, **Not after**). Dragging a bar sets it. If you drop a bar earlier than its
  links allow, it goes to the earliest possible day and says which task holds it. "Clear" in the dialog takes the date
  away, so the task goes back to what its links ask.
- **Fixed.** The task keeps its start, whatever its links say.
- **Deadline.** It never moves anything. A task that ends after it is marked "Late" until it's finished.

A task that is over but not finished is marked "Late" too, with or without a deadline. A group is marked only by its
own deadline. The list of plans counts the same tasks.

A task that has started (progress above 0) keeps its start, and a finished one stays where it is.

## Critical path

Press "Critical path" to color the tasks and links that can't slip without moving the plan's end (in a plan planned
back, its start). The List marks them "Critical" at all times. Finished tasks are never critical.

## Tasks without a date

Tick "No date yet" when you add a task whose date you don't know. It sits in the tree but is left out of the dates and
links. Beside the chart (above the list on a phone), "Without a date" lists such tasks. "Give it a date" opens the task
at its start. You can also draw on its row in the chart.

The pages have no button that takes the dates of a task away again; other programs can, through the
[API](../getting-started.md).

## Working together and undo

Several people can work in one plan. Each sees the others' changes without reloading.

- **The same task.** If somebody else changed a task while you had it open, saving tells you what it is like now and
  what else they changed. Save again to put your change over it. Changes to other tasks don't get in each other's way.
- **Deleted meanwhile.** The dialog says so, and what you typed stays there to copy.
- **No connection.** Your change is kept and saved once the connection is back. The page says so. Keep its tab open
  until then.
- **Undo and Redo** (also Ctrl+Z and Ctrl+Shift+Z, Cmd on a Mac) take back your own changes, one by one. If somebody
  changed the same thing since, the undo is refused and says who. "Skip this change" leaves that one and lets you go
  further back.

Only editors and managers can undo.

## History

**History** lists every change by day, with who made it and what changed. Choose a task to see only its changes. It
keeps 180 days, and always at least the last 200 changes of a plan.

## Archive and delete

Managers find both under "⋯".

- **Archive** stops changes to the tasks. Tick "Archived plans" on Plans to see them; "Bring back" opens one again.
- **Delete** removes the plan with its tasks and history. This can't be undone.

## Keyboard

Everything above works without a mouse. In a dialog, Tab goes from field to field. On the chart:

| Key | Does |
|---|---|
| Arrows | go from cell to cell and bar to bar |
| Enter | on a bar, opens the task; on a cell, types into it |
| F2 | types into a cell |
| Space | folds a group |
| a letter or digit | on a cell: writes into it, in place of what is there |
| Alt+← or → | moves a task by a day (by 5 minutes in a plan of times) |
| Alt+Shift+arrows | moves its row: right puts it into the task above, left takes it out |
| Delete | deletes the task |
| Escape | gives up a drag |

## Phone

A plan opens on its **List**. Tap a task to read, change, move or delete it, and use "Add task". The chart is a tap
away, to look at and scroll; dragging needs a wider screen.

## Limits

- A plan holds at most 5,000 tasks and 10,000 links. Dates run from 1970 to 2199. Times are in steps of 5 minutes.
- Durations count calendar days: no working calendars.
- Whether a plan counts days or times is chosen when it's made and can't be changed later.
- In the List, a long plan shows 200 tasks at first; "Show more" shows the next.
- In a plan of times, a task inside the hour the clocks repeat in autumn is drawn without length.
- Not in this version: your own fields and statuses, saved views, plan templates, copy and paste, assigning people and
  things, baselines, a view of several plans, notices and emails, calendar feeds, CSV, and AI.
