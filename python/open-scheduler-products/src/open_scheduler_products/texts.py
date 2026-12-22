"""The plugin's texts (M10 spec §9), English and German (formal): its error codes' messages and its permissions'
names, as the app shows them."""

from typing import Final

__all__ = ["MESSAGES"]

MESSAGES: Final[dict[str, dict[str, str]]] = {
    "en": {
        "products.people_not_ready": "People isn’t set up yet: enter the company’s country and time zone first.",
        "products.location_unknown": "There’s no such location.",
        "products.location_in_use": "People work at this location: move them to another one first.",
        "products.location_last": "The organization needs at least one location.",
        "products.unknown_account": "There’s no such account in this organization.",
        "products.account_linked": "This account is already linked to another person.",
        "products.not_a_person": "This isn’t a person in People.",
        "products.person_type_kept": "People’s person type can’t be deleted.",
        "products.person_field_kept": "This field is one of People’s own: it can’t be removed or given another type.",
        "products.leave_not_active": "Leave management isn’t added to this organization.",
        "products.leave_last_counted_type": "At least one leave type has to count against the allowance.",
        "products.leave_quota_gone": "The vacation allowance was deleted, so no leave type can count against it.",
        "products.not_a_leave_type": "There’s no such leave type.",
        "products.not_a_leave_quota": "There’s no such allowance.",
        "products.not_a_location": "There’s no such location.",
        "products.permission.people_manage": "Manage people",
        "products.permission.people_manage_planning": "Edit teams, job roles and skills",
        "products.permission.location_manage": "Manage locations",
        "products.permission.people_invite": "Invite people",
        "products.permission.directory_search": "Search the directory",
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
        "products.leave.notice.requested.title": "A {type} request is waiting for you",
        "products.leave_waiting.name": "A leave request is still waiting for you",
        "products.leave_waiting.title": "A {type} request from {person} is still waiting for you",
        "products.leave_waiting.line.1": "{start} – {end}",
        "products.leave.notice.requested.line.1": "{start} – {end}",
        "products.leave.notice.stage_approved.title": "{actor} approved the first stage of a {type} request",
        "products.leave.notice.stage_approved.line.1": "{start} – {end}",
        "products.leave.notice.approved.title": "{type} approved",
        "products.leave.notice.approved.line.1": "{start} – {end}",
        "products.leave.notice.declined.title": "{type} declined",
        "products.leave.notice.declined.line.1": "{start} – {end}",
        "products.leave.notice.withdrawn.title": "{type} withdrawn",
        "products.leave.notice.withdrawn.line.1": "{start} – {end}",
        "products.permission.catalogue_manage": "Manage the equipment catalogue",
        "products.permission.equipment_out_of_service": "Take items out of service",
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
        "products.equipment.page.catalogue": "Catalogue",
        "products.equipment.page.qualifications": "Qualifications",
        "products.equipment.page.reports": "Reports",
        "products.equipment.page.settings": "Settings",
        "products.equipment.notice.requested.title": "A request to book is waiting for you: {type}",
        "products.equipment.notice.booked_for_you.title": "Booked for you: {type}",
        "products.equipment.notice.approved.title": "Booking approved: {type}",
        "products.equipment.notice.declined.title": "Booking declined: {type}",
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
    },
    "de": {
        "products.people_not_ready": "Personen sind noch nicht eingerichtet: Geben Sie zuerst Land und Zeitzone des "
        "Unternehmens an.",
        "products.location_unknown": "Diesen Standort gibt es nicht.",
        "products.location_in_use": "An diesem Standort arbeiten Personen: Ordnen Sie sie zuerst einem anderen zu.",
        "products.location_last": "Die Organisation braucht mindestens einen Standort.",
        "products.unknown_account": "Dieses Konto gibt es in dieser Organisation nicht.",
        "products.account_linked": "Dieses Konto ist bereits mit einer anderen Person verknüpft.",
        "products.not_a_person": "Dies ist keine Person im Personenverzeichnis.",
        "products.person_type_kept": "Der Personentyp des Personenverzeichnisses kann nicht gelöscht werden.",
        "products.person_field_kept": "Dieses Feld gehört zum Personenverzeichnis: Es kann nicht entfernt werden und "
        "keinen anderen Typ bekommen.",
        "products.leave_not_active": "Die Urlaubsverwaltung ist in dieser Organisation nicht hinzugefügt.",
        "products.leave_last_counted_type": "Mindestens eine Abwesenheitsart muss auf den Anspruch zählen.",
        "products.leave_quota_gone": "Der Urlaubsanspruch wurde gelöscht: Es kann keine Abwesenheitsart darauf zählen.",
        "products.not_a_leave_type": "Diese Abwesenheitsart gibt es nicht.",
        "products.not_a_leave_quota": "Diesen Anspruch gibt es nicht.",
        "products.not_a_location": "Diesen Standort gibt es nicht.",
        "products.permission.people_manage": "Personen verwalten",
        "products.permission.people_manage_planning": "Teams, Tätigkeiten und Kenntnisse bearbeiten",
        "products.permission.location_manage": "Standorte verwalten",
        "products.permission.people_invite": "Personen einladen",
        "products.permission.directory_search": "Im Verzeichnis suchen",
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
        "products.leave.notice.requested.title": "Ein Antrag auf {type} wartet auf Sie",
        "products.leave_waiting.name": "Ein Urlaubsantrag wartet noch auf Sie",
        "products.leave_waiting.title": "Ein Antrag auf {type} von {person} wartet noch auf Sie",
        "products.leave_waiting.line.1": "{start} – {end}",
        "products.leave.notice.requested.line.1": "{start} – {end}",
        "products.leave.notice.stage_approved.title": "{actor} hat die erste Stufe eines Antrags auf {type} genehmigt",
        "products.leave.notice.stage_approved.line.1": "{start} – {end}",
        "products.leave.notice.approved.title": "{type} genehmigt",
        "products.leave.notice.approved.line.1": "{start} – {end}",
        "products.leave.notice.declined.title": "{type} abgelehnt",
        "products.leave.notice.declined.line.1": "{start} – {end}",
        "products.leave.notice.withdrawn.title": "{type} zurückgezogen",
        "products.leave.notice.withdrawn.line.1": "{start} – {end}",
        "products.permission.catalogue_manage": "Gerätekatalog verwalten",
        "products.permission.equipment_out_of_service": "Gegenstände außer Betrieb nehmen",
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
        "products.equipment.page.catalogue": "Katalog",
        "products.equipment.page.qualifications": "Einweisungen",
        "products.equipment.page.reports": "Berichte",
        "products.equipment.page.settings": "Einstellungen",
        "products.equipment.notice.requested.title": "Eine Buchungsanfrage wartet auf Sie: {type}",
        "products.equipment.notice.booked_for_you.title": "Für Sie gebucht: {type}",
        "products.equipment.notice.approved.title": "Buchung genehmigt: {type}",
        "products.equipment.notice.declined.title": "Buchung abgelehnt: {type}",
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
    },
}
