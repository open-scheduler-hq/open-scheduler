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
    },
}
