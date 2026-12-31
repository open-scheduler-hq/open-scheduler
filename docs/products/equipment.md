# Equipment & rooms

Equipment & rooms is for things people book: instruments, loan items such as laptops and projectors, and meeting
rooms. People find what is free and book it. Items that need training are booked only by those qualified for them.
The person responsible for an item approves its bookings where that's needed, and loans are checked out and taken back
at the desk, with notices when they're overdue.

This guide is for the admins who set Equipment & rooms up and look after it. Developers who want to build a product of
their own read [Writing a product plugin](../developers/products.md).

![Find & book: a search, a time, a site and the categories, and a card for each item free then](../images/products/equipment-find.png)

- [Adding Equipment & rooms](#adding-equipment--rooms)
- [People and accounts](#people-and-accounts)
- [Roles](#roles)
- [Everyday use](#everyday-use)
- [Pages](#pages)
- [The catalogue](#the-catalogue)
- [Moving over from Snipe-IT](#moving-over-from-snipe-it)
- [Qualifications](#qualifications)
- [Out of service](#out-of-service)
- [Booking links](#booking-links)
- [Settings](#settings)
- [Notices and emails](#notices-and-emails)
- [Data out](#data-out)
- [Describe it](#describe-it)
- [Known limits](#known-limits)

## Adding Equipment & rooms

An organization's admin adds Equipment & rooms in one of two places:

- **At the first run.** After you create your account, "Set up your organization" asks for your company (country and
  region, time zone, language), then lists the products. Press "Add" under Equipment & rooms.
- **Later.** Open **Products** in the sidebar (Admin → Products) and press "Add" under Equipment & rooms.

It asks four questions. You can change each answer later in its Settings and Catalogue.

| Question | Default | What it sets |
|---|---|---|
| Sites | Main site | the buildings or places your items are at, one per line; rooms and labs go inside them later |
| Opens at | 08:00 | the opening hours, Monday to Friday; bookings start and end while it's open |
| Closes at | 18:00 | |
| Categories | Instruments, Loan items, Meeting rooms | the kinds of things you book, one per line |

**Categories.** Keep a name to keep its rules. A name you add starts like loan items. The three kinds start with
these rules, which you change per category in Settings:

| Kind | Times in steps of | Approval | Hand-over | How long | How far ahead |
|---|---|---|---|---|---|
| Instruments | 30 minutes | needed | at the desk | 1 hour to 2 days | 1 to 60 days ahead |
| Loan items | 30 minutes | not needed | at the desk | at most 14 days | at most 180 days ahead |
| Meeting rooms | 15 minutes | not needed | none | at most 1 day | at most 365 days ahead |

Each category books only its own items, so a meeting room's booking can't take a microscope. The opening hours have
your company's public holidays.

When you press "Add", Equipment & rooms makes its pages, its roles, the categories and a group for each site, and
everyone in the organization becomes a Borrower. At the first run, the next step is People. The catalogue is empty:
add your items next ([The catalogue](#the-catalogue)).

Under Admin → Products you can also switch it off ("Switch off" hides its pages from everyone and keeps its data;
"Switch on" brings them back) or delete it ("Delete the product's data", after you type its name). Deleting removes
its workspace with all bookings, the catalogue's tree and the qualifications; the roles stay. The categories and items
stay in the organization: adding the product again takes up the categories, and the Catalogue lists the items as "Not
placed" until you give each a place.

## People and accounts

Equipment & rooms works with **accounts**: whoever signs in can book, and qualifications, approvals and loans belong
to accounts. It doesn't need anyone in People.

- **Inviting.** If your staff are in People (sidebar), tick the people to invite and press "Invite": each gets an email
  with a link that joins the organization. Otherwise invite each person from Organization admin → Members, "Invite
  someone". When the server sends no email, an organization admin passes each invitation's link on from Members.
- **Students and guests** who only borrow can have an account without being in People. Somebody who books once needs
  no account: give them a [booking link](#booking-links).
- **Responsible** on an item, and the person a desk booking is "For", are picked from the organization's accounts.

People in People and accounts are linked by a verified email, or by joining with the invitation made for that person; see [the Leave guide](leave.md#people) for People itself
and how linking works.

## Roles

| Role | Who has it | What it allows |
|---|---|---|
| Borrower | everyone in the organization, from the moment the product is added; invited people too | finding and booking items and rooms (those they're qualified for), their own bookings and loans |
| Desk staff | those you give it | booking for others, checking items out and taking them back, taking items out of service and back in, Today at the desk |
| Equipment admin | those you give it | everything in Equipment & rooms: the catalogue, categories, qualifications, Reports and Settings; approving bookings of items without a Responsible person |
| Organization admins | the organization's admins | everything |

**Responsible isn't a role.** The account named Responsible on an item approves its bookings, where its category
needs approval. For an item without one, the equipment admins approve.

**Giving someone a role.** Desk staff and Equipment admin each have two parts, and people need both. Open
Organization admin → Assignments and press "Add an assignment":

1. Role **Desk staff** (or **Equipment admin**), Who: the member or a group, Where: **Equipment & rooms**. Press "Add".
2. Again with **Desk staff (organization-wide)** (or **Equipment admin (organization-wide)**) and Where: **Whole
   organization**.

The organization-wide part lets desk staff find the person a booking is for, and lets equipment admins add and change
categories and items.

## Everyday use

1. **A borrower books.** On Find & book they pick the day and times, and if they like a category, a site and how many.
   "Search" finds items by a part of their name or place. "Only what is free" is on, so the list shows what they can
   book then; turned off, it shows the rest, with why. They press "Book" on an item, add a note if they like, and press
   "Book", or "Request" when the category needs approval. On a phone, two buttons under the search open the time and the
   other filters.
2. **Approval.** The item's Responsible person, or the equipment admins, find the request under Approvals in the
   header and approve or decline it. If the item is out of service then, the request says so.
3. **Check out.** On the day, the loan is under "To hand over" on Today at the desk. Desk staff press "Check out".
   On a phone they can scan the item's QR code instead: its page lists what to hand over today, with the same button.
4. **Return.** Desk staff press "Return" on Today at the desk ("Due back today") or in the item's details. "It's
   free again from now" is ticked, so a loan that comes back early frees the rest of its time. They can note a problem,
   which stays with the loan, and tick "Take it out of service", with a note of its own that everyone who can see the
   item reads: "Use what you wrote above" takes the problem's words over. "Confirm return" ends the loan, and a line over
   the lists says what was returned.
5. **Overdue.** A loan that was checked out and isn't back after its end is "Overdue" on Today at the desk and on the
   borrower's My bookings, and both the borrower and the desk get a notice.

**All bookings** shows desk staff and equipment admins every item on one timeline, by day, week or month, under the
sites and groups of the Catalogue: who has what, what is free, what is out of service. A bar says how many of an item
with several pieces it takes ("2 of 5"), whom it is for, and its note; "Overdue" comes first when a loan should be back
already. Click or tap it to open the booking, where you check it out, take it back, change or cancel it. To book an item
for someone, draw a time on its row. In the month, double-click a day or draw over several, and set the times in the
form: they start with the first hour the item is free that day, or run from the first day's opening to the last day's
closing. In a row full of bars, press
the item's name, then "Book". "Category" and "Search" narrow the rows. On a phone, book on Find & book instead.

An item you retired, or whose category you archived, takes no new bookings, nor one dragged there from another row. It
has a row only while something is booked in it, and says "No longer offered" or "Category archived" there. What counts
is the period shown, the whole day, week or month, and any day on screen beside it. An item with a last day to come has
its row as any other until then. To sort out what is still booked in such an item, drag it to another item's row, make
it shorter, or open it. You can drag it to another time too, but nothing that is booked ends later than it did once that
is past the item's last day.

A **meeting room** is booked on Rooms: pick the room and draw a time on its day or week, or press "Book" and give the
times. "Book" starts with the first hour the room is free, as an item's details do for their item. "Timeline" beside
"Calendar" shows all rooms under each other, so you see which is free: draw a time on a room's row to book it, or press
a room's name to see what it is and its next days. A room you retired, or whose category you archived, has a row there
only while something is booked in it, as on All bookings, and takes no new bookings; "Book" refuses a day after a room's
last one too. The timeline opens in a day. In a week, a short booking's bar has no room for a name: point at it to see
what it is. The browser remembers which of the two you used last.

**Booking every week.** In the booking form, choose under "Repeat" how often: every day, every weekday, every week,
every two weeks or every month, and under "Until" the last day. The form says how many times that is and which of them
aren't free or fall outside the opening hours; "Book the other 6" then books the rest, and the page says which were left
out. "Every weekday" picked on a weekend begins on the Monday after, and "Every month" on the 31st leaves out the months
without one; the form says so. A booking over several days doesn't repeat, and an item that can only be booked a few
days ahead repeats no further than that. On My bookings each date says "Repeats", and "Cancel booking" asks whether to
cancel only this one or all that are still to come.

**Changing a booking.** Press "Change" beside "Cancel booking", on My bookings or in the booking's details, which a
click on its name opens. On Rooms, click or tap your own booking. Its day, times, note and how many can change; for
another item, make another booking. The form says whether it's possible as you change it, and whether the booking then
waits for approval again. Of a loan that is out, listed under "On loan", only when it's due back can change. On Rooms
and on All bookings you can also drag a booking, or one of its edges: a question then says whose it is, when it was and
when it would be, and who will be told. "Move" saves it, "Cancel" leaves it where it was. A booking that repeats has no "Change" on My bookings: click it on Rooms, or change its
series in Advanced.

## Pages

| Page | Who sees it | What it's for |
|---|---|---|
| Find & book | everyone | the items free at a time, each with its picture and how many are left, a search, and "Book"; "Describe what you need" when AI is on |
| Rooms | everyone | a meeting room's day or week on a calendar, or all rooms' on a timeline; drawing on either books the room |
| My bookings | everyone | their loans out (due back, or overdue since, and where each belongs) with "Change", their bookings to come with "Change" and "Cancel booking", their qualifications |
| Today at the desk | desk staff | loans overdue, to hand over, due back today and (folded) due back later; items out of service now with the bookings in the way, and (folded) those planned to go out of service later |
| All bookings | desk staff | a timeline with a row for every item, by day, week or month, narrowed by category or a search; drawing on a row books the item |
| Catalogue | equipment admins | sites, groups and items; categories and their fields; CSV files; QR codes |
| Qualifications | equipment admins | who may use what, until when |
| Reports | equipment admins | how much each item and category was used over a period |
| Settings | equipment admins | opening hours, sites, each category's and item's rules and hours |

**An item's details** open over the page you are on when you press its name; its QR code opens them as a page of their
own. They show the picture and description, whether it's out of service, what someone needs to book it, and a day and
times to "Book" it for. For desk staff they add "At the desk": what of it is on loan, what to hand over today, and
"Take out of service". Times in them, and in a booking's details, are in Equipment's time zone (the company's); they
name it when yours differs.

**Reports** show, per category and item, the open hours (open and in service), the booked hours of all units (two of
five laptops booked for an hour make 2), and the use: the share of the open hours that was booked, or "Out of service"
or "Closed" for an item with no open hours in the period. An item counts from the day it was added until its last day
offered. A report covers at most 400 days; "Export CSV" saves it.

![Today at the desk: loans overdue, to hand over and due back today, and items out of service](../images/products/equipment-desk.png)

## The catalogue

The Catalogue holds what people book, in a tree: sites at the top, then groups such as rooms or labs, then items. What
you add or edit opens in a dialog over it, and the tree stays as you left it.

- **Items.** "Add an item" asks for its category, name, how many identical pieces it has, a description, the
  category's fields (Picture, Serial number, Location and Responsible; a meeting room has Seats instead of a serial
  number) and its place in the tree. If its category isn't there yet, "Add a category" in the same dialog adds it. An
  item of several pieces is one entry, booked a piece at a time: Find & book says "3 of 5 free". To rename an item or
  change its details later, press its name.
- **Moving and grouping.** Each entry's actions, in its "Actions" menu, move it up, down, into the entry above or out of
  its group. A group can get groups and items inside it ("Add a group inside" in the menu, "Add an item inside" beside
  it). Only an empty group can be removed.
- **Retiring.** An item with bookings can't be deleted. Press its name and give it a "Last day it's offered": after that
  day it's no longer in Find & book and Rooms, and its history stays. Clear the day to offer it again.
- **Categories.** "Add a category" asks for a name and a kind: Instruments, Loan items or Meeting rooms. The kind gives
  its first fields and rules. To rename it or change its fields, press its name; Picture and Responsible stay on every
  category. A category is deleted only when it has no items or bookings left; its rules, opening hours, qualifications
  and limits per person and per group go with it.
- **CSV files.** "Download CSV" in a category's "Actions" menu saves its items (ID, Name, Place, How many, Description,
  and the category's text, number and choice fields). "Import CSV" there reads such a file back: rows are matched by ID,
  a row without one is a new item, and the check shows every row before anything is changed. All rows are imported, or
  none. Pictures and Responsible aren't in the files.
- **A file with several categories.** "Import a CSV file" over the tree reads one with a column for the category. Each
  of its categories goes into one that is there, by its name, or into a new one of the kind you choose, or is left out.
  An item that is in the catalogue already stays in its category. A file has at most 5,000 rows, 5 MB and 100
  categories; split a larger one and import the parts one after the other.
- **QR codes.** "Print QR codes" prints a code for every item, or for a site's or group's. Scanning one opens the
  item's page, after signing in. Set the server's public address before printing
  ([Pictures and QR codes](../self-hosting.md#pictures-and-qr-codes)), or the codes won't open on a phone.

![The Catalogue: sites, groups and items in a tree, and the categories](../images/products/equipment-catalogue.png)

## Moving over from Snipe-IT

Snipe-IT's own CSV export goes into the catalogue as it is, without editing the file. Only a name of more than 200
characters has to be shortened first: the check names its row.

1. **Export from Snipe-IT.** "Reports" → "Custom Asset Report" is the better way: it holds every asset. The export
   button over the list of assets works too, but it saves only the columns and the page of the list you see: show all
   rows first. The columns are recognized when Snipe-IT is set to English or German while you export; you can change
   its language in your profile there. In a file in another language, choose the columns yourself in step 3, the status
   among them, so that archived assets stay out. When you include deleted assets in the report, tick its column
   "Deleted" too: without it nothing in the file says which ones they are, and they come in like the others.
2. **Choose the file.** In the Catalogue, press "Import a CSV file" and choose it.
3. **The columns.** Each shows what it becomes, and you can change it:

   | In Snipe-IT | Here |
   |---|---|
   | Asset Tag | ID, by which the item is found again |
   | Asset Name | Name; an asset without one is called by its tag |
   | Serial | the field Serial number |
   | Model, Manufacturer | lines of the description, or your category's field of that name |
   | Notes | the description |
   | Category | the item's category |
   | Location | its place in the tree |
   | Status, Deleted | only choose which assets come in |
   | anything else | left out; a custom field that is named like a field of yours goes into it |

4. **Categories and places.** What is gone or can't be lent starts out unticked: deleted assets, and every status that
   Snipe-IT's report calls archived or undeployable. Of a status the report calls pending the name decides: archived,
   retired, lost, stolen, sold, scrapped and the like. So it does in the export of the list, which says no more about
   a status. Tick a status to import its assets all the same. What you import can be booked, so look for broken or missing ones among the rest and untick them. Each of
   Snipe-IT's categories goes into yours of the same name; one you don't have is made, for loan items unless you choose
   another kind, or left out. A location is looked for in the tree by its name; the ones that are missing become sites,
   or groups inside a site you choose, or aren't added.
5. **Check and import.** You see every item with its row in the file before anything is changed. All of them are
   imported, or none. With thousands of rows, the check and the import each take a minute or two; see
   [Large files](#large-files).

- **Who has an asset isn't imported.** Names, user names, email addresses and everything else the file says about people
  are neither offered nor sent; the page lists those columns. The report has two columns "Notes", one about the person
  who has the asset and one about the asset: only the asset's is taken. When the file has one "Notes" alone and it
  stands before the status, it may be the person's: it's left out unless you choose it. Everyone who can see an item
  can read its description, so check that your own notes say nothing about people.
- **Loans that are out now** don't come over: enter them at the desk, or import once they're back.
- **Importing again.** The same or a newer export changes the items it made instead of adding them twice, as long as
  their asset tags stay the same. An item keeps its category, and an item whose asset is gone from the file stays: retire
  or delete it yourself. A row without an asset tag gets an ID of its own each time, so importing the file again would
  add its item again; the check says how many such rows there are.
- **Pictures, purchase details, warranties, audits, licenses, accessories and consumables** aren't imported.

A new category has the usual rules of its kind. Look at them in Settings before people book.

### Large files

- At most 5,000 rows, 5 MB and 100 categories in one file, and 500 new places. Split a larger one, for example by
  company or category in Snipe-IT's report, and import the parts one after the other.
- **On SQLite nobody else can save anything while a check or an import runs.** Whoever tries waits, and after half a
  minute at most is asked to try again in a minute; reading goes on. Import thousands of rows when few people work, or
  run Open Scheduler on PostgreSQL: there people go on booking, and only two kinds of change wait: those of the
  catalogue's tree and categories, and those of an item that the import itself changes, its bookings too.
- **A reverse proxy** may give up earlier than the import: many wait 60 seconds for an answer. The page then says that
  the server couldn't be reached or answered with an error, but the import goes on to its end. Look into the Catalogue
  before you import again. To avoid it, let the proxy wait five minutes for Open Scheduler (nginx:
  `proxy_read_timeout 300s;`).

## Qualifications

Some items should be used only by people who were trained on them.

- **Which items need one.** Mark an item "Needs a qualification" in its form, or a whole category in Settings ("Every
  item needs a qualification").
- **Giving one.** On Qualifications, "Give a qualification": find the person, choose a category or an item, and
  optionally a last day. It's valid through that day.
- **Checking.** A qualification must last until the end of a booking. Find & book marks the items a person can't book
  and says why. Desk staff who aren't qualified themselves book such an item "For" someone who is.
- **Ending.** Qualifications ending in the next 30 days are listed first. Changing the last day or removing one leaves
  the bookings ahead that it no longer covers; the page says how many there are. Moving or extending them is checked
  again.
- **Borrowers** see their own on My bookings.

## Out of service

- **Taking an item out of service.** In its details, desk staff press "Take out of service": from now or a planned start,
  until it's back in service or until an end; for an item of several pieces, how many; and a note, which everyone who
  can see the item reads. A return can do the same for the pieces of that loan.
- **Bookings in the way** stay. Today at the desk lists them under the item, so the desk can contact the borrower or
  cancel the booking.
- **Back in service.** "Back in service" on Today at the desk ends it. One planned for later is listed there under
  "Out of service later" until it begins, where "Call it off" cancels it.
- Find & book, the booking form, an item's details and Approvals say when an item is out of service at the time asked.

## Booking links

With a booking link, people without an account book an item: a visitor, a partner company, an employee who never signs
in. It's an address you send or put on a website, and a QR code for a poster at the door.

- **Making one.** Press "Booking link" in an item's details, or in the "Actions" menu of an item or a category in the
  Catalogue, then "Make the link". The dialog then shows the address with "Copy", and the QR code with "Save the QR
  code". A category's link offers all its items. An item or category has one link; Settings → "Booking links" lists all,
  and says why one doesn't work: it's off, it has ended, its category is archived or takes no bookings, or a
  qualification is needed. The dialog says the same, and whether the link's own last day is over or its item is no
  longer offered.
- **Who can use it: anyone who has the address.** They see the item's name, description, picture, place and free times,
  never who booked it or why it isn't free. An item that needs a qualification can't be booked through a link.
- **Approval** is on at first, also where the category's own bookings need none: the equipment admins decide those.
  Untick "Each booking needs approval" to have a booking stand as soon as the visitor confirms their email address.
- **What a stranger can hold.** Anybody with the address can ask, under any name.
  - With approval, a request holds its time until somebody declines it, up to 20 requests per link. With an email server
    it does so only once they confirmed their address; without one, at once.
  - Without approval, one person with several email addresses can fill the calendar, up to 30 bookings an hour.

  So untick approval only for an address few people have, keep the longest booking and the days ahead short, answer
  requests soon, and make a new address when a link is misused.
- **Limits.** Beside the category's own: the longest booking in hours, how many days ahead, and a last day.
  The category's limit per person counts a visitor by their confirmed email address. A limit per group doesn't hold
  visitors: they are in no group.
- **Your privacy notice.** Give its web address, and the page links to it. The page itself says what is kept and how long.
- **Ending it.** Untick "The link is switched on" to pause it. "New address" ends the old one, on a poster too, with the requests
  nobody has confirmed yet. "Delete the link" removes it. Bookings made through it stay each time.

**What a visitor does.** They choose a time, give their name, email address and, if they like, a note. An email brings
them to a page of their own, where they press "Confirm": only then is the item asked for or booked. The same page shows
how it stands, cancels the booking and deletes their data. It can't change a booking: for another time they cancel it
and ask again. Emails tell them of an approval, a decline, a change you made, a cancellation and an overdue loan. All
that still works while you have Equipment & rooms switched off; only new requests stop.

The address in that email is the key to the page, and works until the data is deleted: whoever it's forwarded to can
confirm, cancel and delete as the visitor can.

**What you see.** Such a booking is for "Visitor" to everyone. Those who may approve it, desk staff and equipment admins
also read the name, the email address and the note: on Approvals, on Today at the desk and in the booking's details.

**What is kept.** The name, the email address and the note are deleted 30 days after the booking ends or was called off.
Before that, an equipment admin can press "Save a copy" or "Delete the visitor's data" in the booking's details.
Deleting is about the person, as "Delete my data" on the visitor's own page is: all their bookings with the same email
address lose their name, and those still ahead are cancelled. What they have out goes once it's returned. An address
nobody confirmed may be anyone's, so then only that booking's data goes.

**Without an email server** nobody confirms an address, so every booking through a link needs approval and approvers read
"address not confirmed". The visitor's page is then the only way back to the booking, and the page tells them to copy
its address.

**Limits against misuse.** A link takes at most 30 requests an hour and 20 that wait for an approver at a time, for all
who use it together. An address gets at most 3 emails an hour and holds 5 bookings ahead, but `vera+1@…` counts as
another address than `vera@…`: only approval holds somebody who means it.

## Settings

Settings are for equipment admins. Each section saves on its own.

- **Opening hours.** The times of each weekday, the public holidays, and closed days such as a company holiday.
  Days with other hours set under Advanced are listed and kept.
- **Sites.** The top of the catalogue's tree: added, renamed, ordered and removed when empty.
- **A category's settings:**
  - **Booking limits:** how far ahead a booking can be made and how long it may last, each at least and at most.
  - **Bookings:** the steps times are in, whether bookings need approval, and the hand-over: at the desk, by the
    borrower, or none. Turning approval off leaves the requests already waiting: decide them as before.
  - **Qualifications:** whether every item needs one.
  - **Limit per person:** how many hours one person may book per week or month.
  - **Limit per group:** how many hours each of the chosen groups may book together per week or month. A booking
    counts in every chosen group its person is in, and is refused as soon as one of them is full; the message names
    the group. Whoever is in none of them isn't limited by it. "Add another limit" gives other groups other hours. All
    limits hold at once: of two for the same group, the one that's full first refuses. When a group's members change,
    bookings made before keep counting where they did, until an admin presses "Compute again" on the quota's page in
    Advanced. The limit goes by the groups last known: bookings of someone whose account was disabled or removed stay
    in the count of the groups they were in.
  - **Which opening hours:** the general ones, or its own. Public holidays and closed days apply either way.
  - **Items with their own limits or hours** are listed below.
- **An item's settings** (from its category's list): its category's limits or its own, its category's opening hours or
  its own.
- **Booking links:** every link there is, with what waits, and its dialog ([Booking links](#booking-links)).

## Notices and emails

Notices appear in the bell, and by email when the server sends email. Each person chooses, kind by kind, whether email
is wanted: Notification settings, in the menu behind their initials at the top right.

| When | Who hears | What it says |
|---|---|---|
| a booking needs approval | the item's Responsible person, else the equipment admins | "A request to book is waiting for you: Confocal (Instruments)" |
| the desk books for someone | the person it's for | "Booked for you: Projector 2 (Loan items)" |
| a booking is approved or declined | the person, with the comment | "Booking approved: Confocal (Instruments)" |
| a loan is overdue | the borrower and the desk | "Overdue: Projector 2 was due back …" |
| a loan that is out is due back the next working day | the person who has it | "Projector 2 is due back" |
| a qualification ends within 30 days | the person; the equipment admins get a summary | "Your qualification for Confocal ends soon" |

## Data out

- **"Export CSV"** on All bookings and on Rooms saves the bookings of the items shown, in the period named over the plan,
  one line for each. On Rooms' calendar that is the one room, on its timeline all rooms. On a phone, and in a smaller
  window, it is behind "…", with "Subscribe".
- **"Export CSV"** on Reports saves the use per item and category over the period.
- **"Download CSV"**, in a category's "Actions" menu in the Catalogue, saves its items; "Import CSV" reads them back.
  An export of Snipe-IT's can be imported too ([Moving over from Snipe-IT](#moving-over-from-snipe-it)).
- **"Subscribe"**, on Rooms, makes a private calendar address for Google Calendar, Outlook or another calendar app: on
  the calendar for the room it shows, on the timeline for all its rooms. Choose "Only my bookings" or everyone's, and
  whether to "Show details": without them, each booking shows as "Busy". Copy the address at once: it's shown only once.
  Account settings → "Calendar feeds" lists your feeds, with "New address" and "Delete", and says which rooms a feed
  has; its buttons make one of all rooms, of My bookings or, for desk staff, of All bookings. A room added later isn't
  in a feed made before: make a new one.
- **"Subscribe", on All bookings**, does the same for every item, those added later too. With a category or a search it
  is a feed of the items shown then, 1,000 at most. "Only my bookings" is off here at first.
- **"Subscribe", on My bookings**, does the same for the bookings that are yours, loans and rooms alike. What the desk
  enters for others isn't in its feed, unless it ticks "Also bookings I entered for others", which only those who may
  book for others see; then the time an item it took out of service is in the feed too. The same choice is on Rooms,
  under "Only my bookings". "Show details" is ticked at first here, but not once you tick "Also bookings I entered for
  others". With the address, a line says where to paste it in Google Calendar, Outlook and Apple Calendar.

## Describe it

When the organization's AI books from a sentence (Organization admin → AI, "Booking from a sentence"; see
[the AI guide](../ai.md#booking-from-a-sentence)), Find & book shows "Describe what you need". Someone writes "the
microscope next Monday from 10 to 12" and presses "Go".

- **The time goes into Find & book's own fields**, with the item's category and, for an item of several pieces, how
  many. The list shows what is free then, and a time in the past or off the category's steps can be fixed there.
- **The booking dialog opens filled in** when the item it names can be booked then, with the booking's description,
  as the AI wrote it, as the note. Nothing is booked until the person presses "Book" or "Request".
- **Otherwise a sentence says why.** With no item named: "Which item? Your time is filled in: name the item, or book
  one from the list." With an item that can't be booked then: "Microscope can't be booked then:" and the reason, such
  as a missing qualification, the item being out of service or taken, or a time that is over. When the AI names
  something the person can't book at all: "Nothing you can book matches that: it may need a qualification you don't
  have, or it isn't in the catalogue."
- **One booking at a time.** When the sentence names several items, only the first is taken ("Only Microscope was
  taken: book the others one at a time."); when it repeats, only the first time.

## Known limits

- Find & book asks for all the items it may show at once. It's made for catalogues of hundreds to a few thousand
  items; a much larger catalogue makes it slow.
- If an item is renamed while someone pages through Find & book's list, the next page may show an item twice or skip
  one. Reload the page to see the list again.
- A booking can't start in the past, not even a room for a meeting already under way: book it from the next step on.
- Booking limits are in minutes, hours, days, weeks or months. A limit stored in years (from Advanced or an imported
  setup) shows as "As saved" and is kept as it is.
- Settings shows a category's limits in hours a week or a month. A group's own allowance within a limit, and limits
  counted otherwise (in days, for several categories, only as a warning), are set in Advanced, under Quotas.
- An item's own limits need at least a minimum or a maximum: an item can't drop a limit of its category altogether.
- A few texts that come with the Rooms calendar and timeline themselves weren't reviewed for Equipment's words.
- Outside an item's form, a message about a required field left empty names the field by its key, such as
  "serial_number".
- Not in this version: billing, kiosk check-in, instrument interlocks, sync with room booking systems.
