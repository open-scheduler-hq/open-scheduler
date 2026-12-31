"""The plugin's texts (M10 spec §9), English and German (formal): its error codes' messages and its permissions'
names, as the app shows them."""

from typing import Final

__all__ = ["MESSAGES"]

MESSAGES: Final[dict[str, dict[str, str]]] = {
    "en": {
        "products.plugin.name": "Products",
        "products.plugin.about": (
            "Leave, Equipment & rooms and Resource planning, with the people and locations they share."
        ),
        "products.people_not_ready": "People isn’t set up yet: enter the company’s country and time zone first.",
        "products.location.name": "Location",
        "products.location_unknown": "There’s no such location.",
        "products.location_in_use": "People work at this location: move them to another one first.",
        "products.location_last": "The organization needs at least one location.",
        "products.unknown_account": "There’s no such account in this organization.",
        "products.account_linked": "This account is already linked to another person.",
        "products.not_a_person": "This isn’t a person in People.",
        "products.person_type_kept": "People’s person type can’t be deleted.",
        "products.person_type_people": "People’s person type always holds people: that can’t be turned off.",
        "products.equipment_no_people": "Equipment & rooms books items, never people.",
        "products.person_field_kept": "This field is one of People’s own: it can’t be removed or given another type.",
        "products.leave_not_active": "Leave management isn’t added to this organization.",
        "products.leave_last_counted_type": "At least one leave type has to count against the vacation allowance.",
        "products.leave_allowance_unused": "No leave type would count against “{name}” any more: it would be deleted.",
        "products.leave_allowance_name_taken": "An allowance named “{name}” exists already. Choose another name.",
        "products.leave_counts_changed": (
            "Something changed in the meantime, and this change does something else now. Look at it again before "
            "saving."
        ),
        "products.leave_year_carried": (
            "The leave year can’t be moved: days have already been carried over for “{name}”, and they belong to the "
            "leave year as it is. To move it anyway, turn the carry-over of “{name}” off, ask an admin to delete the "
            "days carried over (under Advanced), then change the first month."
        ),
        "products.not_a_leave_type": "There’s no such leave type.",
        "products.not_a_leave_quota": "There’s no such allowance.",
        "products.not_a_location": "There’s no such location.",
        "products.permission.people_manage": "Manage people",
        "products.permission.people_manage.hint": "Adds, changes and removes people, and sees their private details.",
        "products.permission.people_manage_planning": "Edit teams, job roles and skills",
        "products.permission.people_manage_planning.hint": (
            "Chooses them for each person, but not what there is to choose from; and Resource planning’s open roles."
        ),
        "products.permission.location_manage": "Manage locations",
        "products.permission.location_manage.hint": (
            "Adds, changes and deletes locations, with their public holidays, time zone and working week."
        ),
        "products.permission.people_invite": "Invite people",
        "products.permission.people_invite.hint": "Invites the people in People to sign in.",
        "products.permission.directory_search": "Search the directory",
        "products.permission.directory_search.hint": (
            "Finds every member and group of the organization, to choose them in a form."
        ),
        "products.leave.name": "Leave",
        "products.leave.description": (
            "Leave requests approved by the manager, then HR; allowances per location with carry-over and "
            "pro-rating; sick leave colleagues see only as away."
        ),
        "products.leave.q.year_start_month": "First month of the leave year",
        "products.leave.q.year_start_month.help": "January: the leave year is the calendar year.",
        "products.leave.q.days": "Vacation days a year",
        "products.leave.q.days.help": (
            "For a full-time employee. Each location can have its own later, and each person their own."
        ),
        "products.leave.q.leave_types": "Leave types",
        "products.leave.q.leave_types.help": (
            "Keep a name to keep its settings; change it to rename it; add names for more types. Each can be "
            "changed in Settings."
        ),
        "products.leave.q.max_away": "Most of a team away at once",
        "products.leave.q.max_away.help": "More gives a warning; it doesn’t refuse the request.",
        "products.leave.role.employee": "Employee",
        "products.leave.role.hr": "HR",
        "products.leave.page.home": "My leave",
        "products.leave.page.calendar": "Team calendar",
        "products.leave.page.approvals": "Approvals",
        "products.leave.page.reports": "Reports",
        "products.leave.page.settings": "Settings",
        "products.leave.notice.requested.title": "{resource} asked for {type}",
        "products.leave_waiting.name": "A leave request is still waiting for you",
        "products.leave_waiting.title": "A {type} request from {person} is still waiting for you",
        "products.leave_waiting.line.1": "{start} – {end}",
        "products.leave.notice.requested.line.1": "{start} – {end}",
        # Whose leave: the person (`{resource}`); who asked for it, or approves it, may be someone else (spec §5.4).
        "products.leave.notice.stage_approved.title": (
            "{actor} approved the first stage of a {type} request for {resource}"
        ),
        "products.leave.notice.stage_approved.line.1": "{start} – {end}",
        "products.leave.notice.approved.title": "{type} for {resource} approved",
        "products.leave.notice.approved.line.1": "{start} – {end}",
        "products.leave.notice.declined.title": "{type} for {resource} declined",
        "products.leave.notice.declined.line.1": "{start} – {end}",
        "products.leave.notice.withdrawn.title": "{type} for {resource} withdrawn",
        "products.leave.notice.withdrawn.line.1": "{start} – {end}",
        # A line is left out when its value is empty: shown only when the action came with a comment (spec §5.4).
        "products.leave.notice.requested.line.2": "Comment: {comment}",
        "products.leave.notice.stage_approved.line.2": "Waiting for: {stage}",
        "products.leave.notice.stage_approved.line.3": "Comment: {comment}",
        "products.leave.notice.approved.line.2": "Comment: {comment}",
        "products.leave.notice.declined.line.2": "Comment: {comment}",
        "products.leave.notice.withdrawn.line.2": "Comment: {comment}",
        # What a title says for a name it lacks (the core's `<key>.missing.<name>`): the person or item deleted, or a
        # reader who no longer sees it. German declines them ("für jemanden", "von jemandem").
        "products.leave.notice.missing.type": "leave",
        "products.leave.notice.missing.resource": "someone",
        "products.leave.notice.requested.missing.resource": "someone",
        "products.leave_waiting.missing.type": "leave",
        "products.leave_waiting.missing.person": "someone",
        "products.equipment.notice.missing.type": "equipment",
        "products.equipment.notice.missing.resource": "an item",
        "products.equipment_return_due.missing.resource": "an item",
        "products.qualification_expiring.missing.item": "an item",
        "products.planning.notice.missing.type": "a project",
        "products.planning.notice.missing.resource": "someone",
        "products.permission.catalogue_manage": "Manage the equipment catalogue",
        "products.permission.catalogue_manage.hint": (
            "Adds, changes and deletes the items and categories of Equipment & rooms."
        ),
        "products.permission.equipment_out_of_service": "Take items out of service",
        "products.permission.equipment_out_of_service.hint": (
            "Blocks an item for a repair, for instance, also where it is booked."
        ),
        "products.equipment_not_active": "Equipment & rooms isn’t added to this organization.",
        "products.not_a_category": "There’s no such category.",
        "products.not_an_item": "There’s no such item.",
        "products.category_in_use": "This category still has items or bookings: move or delete them first.",
        "products.category_name_taken": "The name “{name}” is in use already. Choose another name.",
        "products.field_kept": (
            "The picture and the Responsible field belong to every category: they can’t be removed or given another "
            "type."
        ),
        "products.rules_full": (
            "This category holds the most booking rules it can ({max}): give items the same limits as others, or "
            "remove some."
        ),
        "products.rule_in_advanced": (
            "A warning about {kind, select, notice {how far ahead} other {how long}} bookings may be is set for this "
            "item in Advanced: change it there."
        ),
        "products.group_not_empty": (
            "{entries, plural, one {One entry is still in this group} other {# entries are still in this group}}: "
            "move or remove them first."
        ),
        "products.category_kept": (
            "This belongs to a category of Equipment & rooms: delete the category in the catalogue instead."
        ),
        "products.qualified.name": "Qualified people only",
        "products.desk_only.name": "Planned by the desk only",
        "products.not_qualified": (
            "This needs a qualification that the person doesn’t have. Ask the people who look after the equipment."
        ),
        "products.qualification_expired": "The qualification for this doesn’t last until the end of the booking.",
        "products.qualification_exists": "This person already has this qualification: change its end instead.",
        "products.not_a_qualification": "There’s no such qualification.",
        "products.maintenance_by_desk": "Maintenance is planned by the desk: take the item out of service instead.",
        "products.maintenance_gone": (
            "Maintenance was deleted from Equipment & rooms, so nothing can be taken out of service. Ask the "
            "organization’s administrators."
        ),
        "products.already_out_of_service": (
            "{left, plural, =0 {This is already out of service in that time.} one {Only one piece is still in "
            "service in that time.} other {Only # pieces are still in service in that time.}}"
        ),
        "products.outage_over": "This is back in service already.",
        "products.not_back_yet": "It isn't back yet from an earlier loan.",
        "products.out_of_service_then": "{resource_name} is out of service then.",
        "products.not_an_outage": "Nothing is out of service by this id.",
        "products.equipment_return_due.name": "Something you borrowed is due back",
        "products.equipment_return_due.title": "{resource} is due back",
        "products.equipment_return_due.line.1": "Please return it by {end}.",
        "products.qualification_expiring.name": "A qualification of yours ends soon",
        "products.qualification_expiring.title": "Your qualification for {item} ends soon",
        "products.qualification_expiring.line.1": "Valid until {until}",
        "products.qualifications_expiring.name": "Qualifications end soon (for equipment admins)",
        "products.qualifications_expiring.title": "Qualifications ending soon: {count}",
        "products.qualifications_expiring.line.1": "The first ends on {until}",
        "products.equipment.name": "Equipment & rooms",
        "products.equipment.description": (
            "Instruments, loan items and meeting rooms: booked by who is qualified, approved by the person "
            "responsible, checked out and returned at the desk."
        ),
        "products.equipment.q.sites": "Sites",
        "products.equipment.q.sites.help": (
            "Buildings or places your items are at. Rooms and labs can be added within them later."
        ),
        "products.equipment.q.opening": "Opens at",
        "products.equipment.q.opening.help": "Monday to Friday. A category or an item can have its own hours later.",
        "products.equipment.q.closing": "Closes at",
        "products.equipment.q.closing.help": "Bookings start and end while it’s open.",
        "products.equipment.q.categories": "Categories",
        "products.equipment.q.categories.help": (
            "Keep a name to keep its rules: instruments need approval, loan items are lent at the desk, meeting "
            "rooms are booked in 15-minute steps. A name you add starts like loan items."
        ),
        "products.equipment.role.borrower": "Borrower",
        "products.equipment.role.desk": "Desk staff",
        "products.equipment.role.admin": "Equipment admin",
        "products.equipment.page.home": "Find & book",
        "products.equipment.page.calendar": "Rooms",
        "products.equipment.page.bookings": "My bookings",
        "products.equipment.page.desk": "Today at the desk",
        "products.equipment.page.all": "All bookings",
        "products.equipment.page.catalogue": "Catalogue",
        "products.equipment.page.qualifications": "Qualifications",
        "products.equipment.page.reports": "Reports",
        "products.equipment.page.settings": "Settings",
        # Which item (`{resource}`): an approver may look after many, a borrower have booked several (spec §6.4).
        "products.equipment.notice.requested.title": "A request to book is waiting for you: {resource} ({type})",
        "products.equipment.notice.booked_for_you.title": "Booked for you: {resource} ({type})",
        "products.equipment.notice.approved.title": "Booking approved: {resource} ({type})",
        "products.equipment.notice.declined.title": "Booking declined: {resource} ({type})",
        "products.equipment.notice.overdue.title": "Overdue: {resource} was due back {end}",
        "products.equipment.notice.requested.line.1": "{start} – {end}",
        "products.equipment.notice.booked_for_you.line.1": "{start} – {end}",
        "products.equipment.notice.approved.line.1": "{start} – {end}",
        "products.equipment.notice.declined.line.1": "{start} – {end}",
        "products.equipment.notice.approved.line.2": "Comment: {comment}",
        "products.equipment.notice.declined.line.2": "Comment: {comment}",
        "products.equipment.notice.overdue.line.1": (
            "If you have it, please bring it back or ask the desk for more time."
        ),
        # Booking links without a login (M10 spec §6.5)
        "products.link_gone": "This booking link isn’t in use.",
        "products.link_exists": "There’s a booking link for this already.",
        "products.links_full": "The organization has {max, number} booking links, as many as it may have.",
        "products.link_qualified": (
            "Only qualified people can book this, and a visitor has no qualification: it can’t have a booking link."
        ),
        "products.not_a_link": "There’s no such booking link.",
        "products.visitors_unsupported": "This server takes no bookings from visitors.",
        "products.not_a_visit": "Nothing is kept of a visitor for this booking.",
        "products.visit_gone": "There’s no booking at this address.",
        "products.visit_taken": "It isn’t free at that time.",
        "products.visit_refused": "It can’t be booked at that time.",
        "products.visit_not_bookable": "It can’t be booked at that time.",
        "products.link_last_day": "Bookings through this link end on {last_day}.",
        "products.visit_too_many": "Too many requests at the moment. Try again later.",
        "products.visit_ahead": "You have {max, number} bookings ahead, as many as you may have.",
        "products.visit_out": "The item was handed out and isn’t back yet. Return it first.",
        "products.visit_over": "The booking is over, or was cancelled or declined already.",
        "products.visitor.open": "Open my booking",
        "products.visitor.confirm.title": "Confirm your booking request: {item}",
        "products.visitor.confirm.line.1": "{start} – {end}",
        "products.visitor.confirm.line.2": (
            "Someone asked {organization} for this booking and gave your email address. Nothing is booked until you "
            "confirm it, within 24 hours."
        ),
        "products.visitor.confirm.line.3": "If it wasn’t you, do nothing: your address is deleted.",
        "products.visitor.confirm.action": "Look at it and confirm",
        "products.visitor.approved.title": "Booking approved: {item}",
        "products.visitor.approved.line.1": "{start} – {end}",
        "products.visitor.approved.line.2": "At: {organization}",
        "products.visitor.approved.line.3": "Comment: {comment}",
        "products.visitor.declined.title": "Booking declined: {item}",
        "products.visitor.declined.line.1": "{start} – {end}",
        "products.visitor.declined.line.2": "At: {organization}",
        "products.visitor.declined.line.3": "Comment: {comment}",
        "products.visitor.cancelled.title": "Booking cancelled: {item}",
        "products.visitor.cancelled.line.1": "{start} – {end}",
        "products.visitor.cancelled.line.2": "At: {organization}",
        "products.visitor.cancelled.line.3": "Comment: {comment}",
        "products.visitor.updated.title": "Booking changed: {item}",
        "products.visitor.updated.line.1": "Now: {start} – {end}",
        "products.visitor.updated.line.2": "At: {organization}",
        "products.visitor.overdue.title": "Overdue: {item} was due back {end}",
        "products.visitor.overdue.line.1": "Please bring it back to {organization}, or ask there for more time.",
        # Resource planning (M10 spec §7)
        "products.planning.name": "Resource planning",
        "products.planning.description": (
            "Who works on which project, and how much: people and open roles by team, allocations in hours a day, "
            "budgets, and who is over capacity."
        ),
        "products.planning.q.teams": "Teams",
        "products.planning.q.teams.help": "The plan shows people by team. You can add teams later.",
        "products.planning.q.first_project": "First project",
        "products.planning.q.first_project.help": "Optional: add more projects later.",
        "products.planning.role.member": "Team member",
        "products.planning.role.planner": "Planner",
        "products.planning.page.home": "Schedule",
        "products.planning.page.mine": "My schedule",
        "products.planning.page.projects": "Projects",
        "products.planning.page.reports": "Reports",
        "products.planning.page.settings": "Settings",
        "products.planning.notice.booking.booked_for_you.title": "You’re planned on {type}",
        # A change or removal reaches who made the allocation too: whose it is (`{resource}`), not "your".
        "products.planning.notice.booking.changed.title": "{resource}’s allocation on {type} changed",
        "products.planning.notice.booking.deleted.title": "{resource}’s allocation on {type} was removed",
        "products.planning.notice.series.booked_for_you.title": "You’re planned on {type}, repeating",
        "products.planning.notice.series.changed.title": "{resource}’s repeating allocation on {type} changed",
        "products.planning.notice.series.deleted.title": "{resource}’s repeating allocation on {type} was removed",
        "products.planning.notice.booking.booked_for_you.line.1": "{start} – {end}",
        "products.planning.notice.booking.changed.line.1": "{start} – {end}",
        "products.planning.notice.booking.deleted.line.1": "{start} – {end}",
        "products.planning.notice.series.booked_for_you.line.1": "First {start} – {end}",
        "products.planning.notice.series.changed.line.1": "First {start} – {end}",
        "products.planning.notice.series.deleted.line.1": "First {start} – {end}",
        "products.planning_missing": (
            "Resource planning isn’t set up here, or its project template was deleted. Ask the organization’s "
            "administrators to add Resource planning again."
        ),
        "products.not_a_client": "There’s no such client.",
        "products.client_name_taken": "A client named “{name}” exists already. Choose another name.",
        "products.not_a_project": "There’s no such project.",
        "products.project_name_taken": "A project named “{name}” exists already. Choose another name.",
        "products.not_a_role": "There’s no such open role.",
        "products.role_in_use": (
            "{allocations, plural, one {This open role still has an allocation to come} other {This open role still "
            "has # allocations to come}}. Give them to a person first, or remove them."
        ),
        # Swap in a person (M10 spec §7.1)
        "products.swap_stale": (
            "An allocation of this open role changed in the meantime, so nothing was moved. Look again and swap once "
            "more."
        ),
    },
    "de": {
        "products.plugin.name": "Produkte",
        "products.plugin.about": (
            "Urlaub, Geräte & Räume und Ressourcenplanung, mit den gemeinsamen Personen und Standorten."
        ),
        "products.people_not_ready": "Personen sind noch nicht eingerichtet: Geben Sie zuerst Land und Zeitzone des "
        "Unternehmens an.",
        "products.location.name": "Standort",
        "products.location_unknown": "Diesen Standort gibt es nicht.",
        "products.location_in_use": "An diesem Standort arbeiten Personen: Ordnen Sie sie zuerst einem anderen zu.",
        "products.location_last": "Die Organisation braucht mindestens einen Standort.",
        "products.unknown_account": "Dieses Konto gibt es in dieser Organisation nicht.",
        "products.account_linked": "Dieses Konto ist bereits mit einer anderen Person verknüpft.",
        "products.not_a_person": "Dies ist keine Person im Personenverzeichnis.",
        "products.person_type_kept": "Der Personentyp des Personenverzeichnisses kann nicht gelöscht werden.",
        "products.person_type_people": (
            "Der Personentyp des Personenverzeichnisses enthält immer Personen: Das lässt sich nicht abschalten."
        ),
        "products.equipment_no_people": "Geräte & Räume bucht Gegenstände, niemals Personen.",
        "products.person_field_kept": "Dieses Feld gehört zum Personenverzeichnis: Es kann nicht entfernt werden und "
        "keinen anderen Typ bekommen.",
        "products.leave_not_active": "Die Urlaubsverwaltung ist in dieser Organisation nicht hinzugefügt.",
        "products.leave_last_counted_type": "Mindestens eine Abwesenheitsart muss auf den Urlaubsanspruch zählen.",
        "products.leave_allowance_unused": (
            "Auf „{name}“ würde keine Abwesenheitsart mehr zählen: Der Anspruch würde gelöscht."
        ),
        "products.leave_allowance_name_taken": (
            "Einen Anspruch „{name}“ gibt es bereits. Wählen Sie einen anderen Namen."
        ),
        "products.leave_counts_changed": (
            "Inzwischen hat sich etwas geändert, und die Änderung bewirkt nun etwas anderes. Sehen Sie sie sich vor "
            "dem Speichern noch einmal an."
        ),
        "products.leave_year_carried": (
            "Das Urlaubsjahr lässt sich nicht verschieben: Für „{name}“ wurden bereits Tage übertragen, und die "
            "gehören zum Urlaubsjahr, wie es jetzt ist. Soll es trotzdem verschoben werden: den Übertrag für „{name}“ "
            "ausschalten, die übertragenen Tage von einem Admin unter „Erweitert“ löschen lassen und dann den ersten "
            "Monat ändern."
        ),
        "products.not_a_leave_type": "Diese Abwesenheitsart gibt es nicht.",
        "products.not_a_leave_quota": "Diesen Anspruch gibt es nicht.",
        "products.not_a_location": "Diesen Standort gibt es nicht.",
        "products.permission.people_manage": "Personen verwalten",
        "products.permission.people_manage.hint": (
            "Fügt Personen hinzu, ändert und entfernt sie und sieht ihre privaten Angaben."
        ),
        "products.permission.people_manage_planning": "Teams, Tätigkeiten und Kenntnisse bearbeiten",
        "products.permission.people_manage_planning.hint": (
            "Wählt sie bei jeder Person aus, aber nicht, was zur Auswahl steht; dazu die offenen Stellen der "
            "Ressourcenplanung."
        ),
        "products.permission.location_manage": "Standorte verwalten",
        "products.permission.location_manage.hint": (
            "Legt Standorte an, ändert und löscht sie, mit Feiertagen, Zeitzone und Arbeitswoche."
        ),
        "products.permission.people_invite": "Personen einladen",
        "products.permission.people_invite.hint": "Lädt die Personen aus „Personen“ ein, sich anzumelden.",
        "products.permission.directory_search": "Im Verzeichnis suchen",
        "products.permission.directory_search.hint": (
            "Findet alle Mitglieder und Gruppen der Organisation, um sie in einem Formular auszuwählen."
        ),
        "products.leave.name": "Urlaub",
        "products.leave.description": (
            "Urlaubsanträge, genehmigt von der Führungskraft und dann der Personalabteilung; Ansprüche pro "
            "Standort mit Übertrag und anteiliger Berechnung; Krankheit, die Kollegen nur als abwesend sehen."
        ),
        "products.leave.q.year_start_month": "Erster Monat des Urlaubsjahres",
        "products.leave.q.year_start_month.help": "Januar: Das Urlaubsjahr ist das Kalenderjahr.",
        "products.leave.q.days": "Urlaubstage pro Jahr",
        "products.leave.q.days.help": (
            "Für Vollzeitbeschäftigte. Später kann jeder Standort eigene haben und jede Person eigene."
        ),
        "products.leave.q.leave_types": "Abwesenheitsarten",
        "products.leave.q.leave_types.help": (
            "Behalten Sie einen Namen, bleiben seine Einstellungen; ändern Sie ihn, wird die Art umbenannt; "
            "weitere Namen ergeben weitere Arten. Alles lässt sich in den Einstellungen ändern."
        ),
        "products.leave.q.max_away": "Höchstens gleichzeitig abwesend pro Team",
        "products.leave.q.max_away.help": "Mehr ergibt eine Warnung, keine Ablehnung des Antrags.",
        "products.leave.role.employee": "Beschäftigte",
        "products.leave.role.hr": "Personalabteilung",
        "products.leave.page.home": "Mein Urlaub",
        "products.leave.page.calendar": "Teamkalender",
        "products.leave.page.approvals": "Genehmigungen",
        "products.leave.page.reports": "Berichte",
        "products.leave.page.settings": "Einstellungen",
        "products.leave.notice.requested.title": "{resource} hat beantragt: {type}",
        "products.leave_waiting.name": "Ein Urlaubsantrag wartet noch auf Sie",
        "products.leave_waiting.title": "Ein Antrag auf {type} von {person} wartet noch auf Sie",
        "products.leave_waiting.line.1": "{start} – {end}",
        "products.leave.notice.requested.line.1": "{start} – {end}",
        "products.leave.notice.stage_approved.title": (
            "{actor} hat die erste Stufe eines Antrags auf {type} für {resource} genehmigt"
        ),
        "products.leave.notice.stage_approved.line.1": "{start} – {end}",
        "products.leave.notice.approved.title": "{type} für {resource} genehmigt",
        "products.leave.notice.approved.line.1": "{start} – {end}",
        "products.leave.notice.declined.title": "{type} für {resource} abgelehnt",
        "products.leave.notice.declined.line.1": "{start} – {end}",
        "products.leave.notice.withdrawn.title": "{type} für {resource} zurückgezogen",
        "products.leave.notice.withdrawn.line.1": "{start} – {end}",
        "products.leave.notice.requested.line.2": "Kommentar: {comment}",
        "products.leave.notice.stage_approved.line.2": "Wartet auf: {stage}",
        "products.leave.notice.stage_approved.line.3": "Kommentar: {comment}",
        "products.leave.notice.approved.line.2": "Kommentar: {comment}",
        "products.leave.notice.declined.line.2": "Kommentar: {comment}",
        "products.leave.notice.withdrawn.line.2": "Kommentar: {comment}",
        "products.leave.notice.missing.type": "Abwesenheit",
        "products.leave.notice.missing.resource": "jemanden",
        "products.leave.notice.requested.missing.resource": "jemand",
        "products.leave_waiting.missing.type": "Abwesenheit",
        "products.leave_waiting.missing.person": "jemandem",
        "products.equipment.notice.missing.type": "Geräte",
        "products.equipment.notice.missing.resource": "ein Gegenstand",
        "products.equipment_return_due.missing.resource": "ein Gegenstand",
        "products.qualification_expiring.missing.item": "einen Gegenstand",
        "products.planning.notice.missing.type": "ein Projekt",
        "products.planning.notice.missing.resource": "jemandem",
        "products.permission.catalogue_manage": "Gerätekatalog verwalten",
        "products.permission.catalogue_manage.hint": (
            "Legt die Gegenstände und Kategorien von Geräte & Räume an, ändert und löscht sie."
        ),
        "products.permission.equipment_out_of_service": "Gegenstände außer Betrieb nehmen",
        "products.permission.equipment_out_of_service.hint": (
            "Sperrt einen Gegenstand, etwa für eine Reparatur, auch wo er gebucht ist."
        ),
        "products.equipment_not_active": "Geräte & Räume ist in dieser Organisation nicht hinzugefügt.",
        "products.not_a_category": "Diese Kategorie gibt es nicht.",
        "products.not_an_item": "Diesen Gegenstand gibt es nicht.",
        "products.category_in_use": (
            "Diese Kategorie hat noch Gegenstände oder Buchungen: Verschieben oder löschen Sie diese zuerst."
        ),
        "products.category_name_taken": "Der Name „{name}“ ist bereits vergeben. Wählen Sie einen anderen Namen.",
        "products.field_kept": (
            "Das Bild und das Feld „Verantwortlich“ gehören zu jeder Kategorie: Sie können weder entfernt werden noch "
            "einen anderen Typ bekommen."
        ),
        "products.rules_full": (
            "Diese Kategorie hat bereits so viele Buchungsregeln wie möglich ({max}): Geben Sie Gegenständen dieselben "
            "Grenzen wie anderen, oder entfernen Sie einige."
        ),
        "products.rule_in_advanced": (
            "Für diesen Gegenstand ist unter „Erweitert“ eine Warnung {kind, select, notice {zur Vorlaufzeit} other "
            "{zur Dauer}} eingerichtet: Ändern Sie sie dort."
        ),
        "products.group_not_empty": (
            "{entries, plural, one {In dieser Gruppe ist noch ein Eintrag} other {In dieser Gruppe sind noch # "
            "Einträge}}: Verschieben oder entfernen Sie diese zuerst."
        ),
        "products.category_kept": (
            "Das gehört zu einer Kategorie von Geräte & Räume: Löschen Sie stattdessen die Kategorie im Katalog."
        ),
        "products.qualified.name": "Nur für Eingewiesene",
        "products.desk_only.name": "Nur durch die Ausgabe",
        "products.not_qualified": (
            "Dafür ist eine Einweisung nötig, die diese Person nicht hat. Fragen Sie die Geräteverwaltung."
        ),
        "products.qualification_expired": "Die Einweisung dafür gilt nicht bis zum Ende der Buchung.",
        "products.qualification_exists": "Diese Person hat diese Einweisung bereits: Ändern Sie stattdessen ihr Ende.",
        "products.not_a_qualification": "Diese Einweisung gibt es nicht.",
        "products.maintenance_by_desk": (
            "Wartungen plant die Ausgabe: Nehmen Sie den Gegenstand stattdessen außer Betrieb."
        ),
        "products.maintenance_gone": (
            "„Wartung“ wurde aus Geräte & Räume gelöscht, daher lässt sich nichts außer Betrieb nehmen. Wenden Sie "
            "sich an die Administratoren der Organisation."
        ),
        "products.already_out_of_service": (
            "{left, plural, =0 {Das ist in dieser Zeit bereits außer Betrieb.} one {In dieser Zeit ist nur noch "
            "ein Stück in Betrieb.} other {In dieser Zeit sind nur noch # Stück in Betrieb.}}"
        ),
        "products.outage_over": "Das ist bereits wieder in Betrieb.",
        "products.not_back_yet": "Es ist von einer früheren Ausleihe noch nicht zurück.",
        "products.out_of_service_then": "{resource_name} ist dann außer Betrieb.",
        "products.not_an_outage": "Dazu ist nichts außer Betrieb.",
        "products.equipment_return_due.name": "Etwas Ausgeliehenes muss zurückgegeben werden",
        "products.equipment_return_due.title": "{resource}: Rückgabe steht an",
        "products.equipment_return_due.line.1": "Bitte geben Sie es bis {end} zurück.",
        "products.qualification_expiring.name": "Eine Ihrer Einweisungen endet bald",
        "products.qualification_expiring.title": "Ihre Einweisung für {item} endet bald",
        "products.qualification_expiring.line.1": "Gültig bis {until}",
        "products.qualifications_expiring.name": "Einweisungen enden bald (für die Geräteverwaltung)",
        "products.qualifications_expiring.title": "Bald endende Einweisungen: {count}",
        "products.qualifications_expiring.line.1": "Die erste endet am {until}",
        "products.equipment.name": "Geräte & Räume",
        "products.equipment.description": (
            "Geräte, Leihgeräte und Besprechungsräume: gebucht von eingewiesenen Personen, genehmigt von der "
            "verantwortlichen Person, ausgegeben und zurückgenommen an der Ausgabe."
        ),
        "products.equipment.q.sites": "Standorte",
        "products.equipment.q.sites.help": (
            "Gebäude oder Orte, an denen sich die Gegenstände befinden. Räume und Labore lassen sich darin später "
            "anlegen."
        ),
        "products.equipment.q.opening": "Öffnet um",
        "products.equipment.q.opening.help": (
            "Montag bis Freitag. Kategorien und einzelne Gegenstände können später eigene Zeiten haben."
        ),
        "products.equipment.q.closing": "Schließt um",
        "products.equipment.q.closing.help": "Buchungen beginnen und enden innerhalb der Öffnungszeiten.",
        "products.equipment.q.categories": "Kategorien",
        "products.equipment.q.categories.help": (
            "Behalten Sie einen Namen, um seine Regeln zu behalten: Geräte brauchen eine Genehmigung, Leihgeräte "
            "gibt die Ausgabe aus, Besprechungsräume werden in 15-Minuten-Schritten gebucht. Neue Namen beginnen "
            "wie Leihgeräte."
        ),
        "products.equipment.role.borrower": "Nutzerin oder Nutzer",
        "products.equipment.role.desk": "Ausgabe",
        "products.equipment.role.admin": "Geräteverwaltung",
        "products.equipment.page.home": "Suchen & buchen",
        "products.equipment.page.calendar": "Räume",
        "products.equipment.page.bookings": "Meine Buchungen",
        "products.equipment.page.desk": "Heute an der Ausgabe",
        "products.equipment.page.all": "Alle Buchungen",
        "products.equipment.page.catalogue": "Katalog",
        "products.equipment.page.qualifications": "Einweisungen",
        "products.equipment.page.reports": "Berichte",
        "products.equipment.page.settings": "Einstellungen",
        "products.equipment.notice.requested.title": "Eine Buchungsanfrage wartet auf Sie: {resource} ({type})",
        "products.equipment.notice.booked_for_you.title": "Für Sie gebucht: {resource} ({type})",
        "products.equipment.notice.approved.title": "Buchung genehmigt: {resource} ({type})",
        "products.equipment.notice.declined.title": "Buchung abgelehnt: {resource} ({type})",
        "products.equipment.notice.overdue.title": "Überfällig: {resource}, Rückgabe war fällig {end}",
        "products.equipment.notice.requested.line.1": "{start} – {end}",
        "products.equipment.notice.booked_for_you.line.1": "{start} – {end}",
        "products.equipment.notice.approved.line.1": "{start} – {end}",
        "products.equipment.notice.declined.line.1": "{start} – {end}",
        "products.equipment.notice.approved.line.2": "Kommentar: {comment}",
        "products.equipment.notice.declined.line.2": "Kommentar: {comment}",
        "products.equipment.notice.overdue.line.1": (
            "Falls Sie es haben, bringen Sie es bitte zurück oder bitten Sie die Ausgabe um mehr Zeit."
        ),
        # Buchungslinks ohne Anmeldung (M10 spec §6.5)
        "products.link_gone": "Dieser Buchungslink ist nicht in Gebrauch.",
        "products.link_exists": "Dafür gibt es bereits einen Buchungslink.",
        "products.links_full": "Die Organisation hat {max, number} Buchungslinks, mehr sind nicht möglich.",
        "products.link_qualified": (
            "Das dürfen nur eingewiesene Personen buchen, und Gäste haben keine Einweisung: Ein Buchungslink ist "
            "dafür nicht möglich."
        ),
        "products.not_a_link": "Diesen Buchungslink gibt es nicht.",
        "products.visitors_unsupported": "Dieser Server nimmt keine Buchungen von Gästen an.",
        "products.not_a_visit": "Zu dieser Buchung ist nichts über einen Gast gespeichert.",
        "products.visit_gone": "Unter dieser Adresse gibt es keine Buchung.",
        "products.visit_taken": "Zu dieser Zeit ist es nicht frei.",
        "products.visit_refused": "Zu dieser Zeit kann es nicht gebucht werden.",
        "products.visit_not_bookable": "Zu dieser Zeit kann es nicht gebucht werden.",
        "products.link_last_day": "Über diesen Link sind Buchungen bis {last_day} möglich.",
        "products.visit_too_many": "Zurzeit gibt es zu viele Anfragen. Versuchen Sie es später noch einmal.",
        "products.visit_ahead": "Sie haben {max, number} anstehende Buchungen, mehr sind nicht möglich.",
        "products.visit_out": "Der Gegenstand wurde ausgegeben und ist noch nicht zurück. Geben Sie ihn zuerst zurück.",
        "products.visit_over": "Die Buchung ist vorbei oder wurde bereits storniert oder abgelehnt.",
        "products.visitor.open": "Meine Buchung öffnen",
        "products.visitor.confirm.title": "Bestätigen Sie Ihre Buchungsanfrage: {item}",
        "products.visitor.confirm.line.1": "{start} – {end}",
        "products.visitor.confirm.line.2": (
            "Jemand hat diese Buchung bei {organization} angefragt und Ihre E-Mail-Adresse angegeben. Gebucht wird "
            "erst, wenn Sie sie innerhalb von 24 Stunden bestätigen."
        ),
        "products.visitor.confirm.line.3": (
            "Wenn Sie das nicht waren, müssen Sie nichts tun: Ihre Adresse wird gelöscht."
        ),
        "products.visitor.confirm.action": "Ansehen und bestätigen",
        "products.visitor.approved.title": "Buchung genehmigt: {item}",
        "products.visitor.approved.line.1": "{start} – {end}",
        "products.visitor.approved.line.2": "Bei: {organization}",
        "products.visitor.approved.line.3": "Kommentar: {comment}",
        "products.visitor.declined.title": "Buchung abgelehnt: {item}",
        "products.visitor.declined.line.1": "{start} – {end}",
        "products.visitor.declined.line.2": "Bei: {organization}",
        "products.visitor.declined.line.3": "Kommentar: {comment}",
        "products.visitor.cancelled.title": "Buchung storniert: {item}",
        "products.visitor.cancelled.line.1": "{start} – {end}",
        "products.visitor.cancelled.line.2": "Bei: {organization}",
        "products.visitor.cancelled.line.3": "Kommentar: {comment}",
        "products.visitor.updated.title": "Buchung geändert: {item}",
        "products.visitor.updated.line.1": "Jetzt: {start} – {end}",
        "products.visitor.updated.line.2": "Bei: {organization}",
        "products.visitor.overdue.title": "Überfällig: {item}, Rückgabe war fällig {end}",
        "products.visitor.overdue.line.1": (
            "Bitte bringen Sie es zu {organization} zurück oder bitten Sie dort um mehr Zeit."
        ),
        # Ressourcenplanung (M10 spec §7)
        "products.planning.name": "Ressourcenplanung",
        "products.planning.description": (
            "Wer an welchem Projekt arbeitet und wie viel: Personen und offene Stellen nach Team, Zuteilungen in "
            "Stunden pro Tag, Budgets, und wer überplant ist."
        ),
        "products.planning.q.teams": "Teams",
        "products.planning.q.teams.help": (
            "Die Planung zeigt Personen nach Team. Weitere Teams können Sie später hinzufügen."
        ),
        "products.planning.q.first_project": "Erstes Projekt",
        "products.planning.q.first_project.help": "Optional: Weitere Projekte können Sie später hinzufügen.",
        "products.planning.role.member": "Teammitglied",
        "products.planning.role.planner": "Planer",
        "products.planning.page.home": "Einsatzplan",
        "products.planning.page.mine": "Mein Zeitplan",
        "products.planning.page.projects": "Projekte",
        "products.planning.page.reports": "Berichte",
        "products.planning.page.settings": "Einstellungen",
        "products.planning.notice.booking.booked_for_you.title": "Sie sind für {type} eingeplant",
        "products.planning.notice.booking.changed.title": "Zuteilung von {resource} für {type} wurde geändert",
        "products.planning.notice.booking.deleted.title": "Zuteilung von {resource} für {type} wurde entfernt",
        "products.planning.notice.series.booked_for_you.title": "Sie sind wiederkehrend für {type} eingeplant",
        "products.planning.notice.series.changed.title": (
            "Wiederkehrende Zuteilung von {resource} für {type} wurde geändert"
        ),
        "products.planning.notice.series.deleted.title": (
            "Wiederkehrende Zuteilung von {resource} für {type} wurde entfernt"
        ),
        "products.planning.notice.booking.booked_for_you.line.1": "{start} – {end}",
        "products.planning.notice.booking.changed.line.1": "{start} – {end}",
        "products.planning.notice.booking.deleted.line.1": "{start} – {end}",
        "products.planning.notice.series.booked_for_you.line.1": "Zuerst {start} – {end}",
        "products.planning.notice.series.changed.line.1": "Zuerst {start} – {end}",
        "products.planning.notice.series.deleted.line.1": "Zuerst {start} – {end}",
        "products.planning_missing": (
            "Die Ressourcenplanung ist hier nicht eingerichtet, oder ihre Projektvorlage wurde gelöscht. Bitten Sie "
            "die Administratoren der Organisation, die Ressourcenplanung erneut hinzuzufügen."
        ),
        "products.not_a_client": "Diesen Kunden gibt es nicht.",
        "products.client_name_taken": "Einen Kunden „{name}“ gibt es bereits. Wählen Sie einen anderen Namen.",
        "products.not_a_project": "Dieses Projekt gibt es nicht.",
        "products.project_name_taken": "Ein Projekt „{name}“ gibt es bereits. Wählen Sie einen anderen Namen.",
        "products.not_a_role": "Diese offene Stelle gibt es nicht.",
        "products.role_in_use": (
            "{allocations, plural, one {Diese offene Stelle hat noch eine kommende Zuteilung} other {Diese offene "
            "Stelle hat noch # kommende Zuteilungen}}. Geben Sie sie zuerst einer Person, oder entfernen Sie sie."
        ),
        # Swap in a person (M10 spec §7.1)
        "products.swap_stale": (
            "Eine Zuteilung dieser offenen Stelle wurde inzwischen geändert, deshalb wurde nichts verschoben. Sehen "
            "Sie sie erneut an und tauschen Sie noch einmal."
        ),
    },
}
