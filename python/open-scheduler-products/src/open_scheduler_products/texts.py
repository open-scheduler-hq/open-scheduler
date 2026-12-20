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
        "products.permission.people_manage": "Manage people",
        "products.permission.people_manage_planning": "Edit teams, job roles and skills",
        "products.permission.location_manage": "Manage locations",
        "products.permission.people_invite": "Invite people",
        "products.permission.directory_search": "Search the directory",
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
        "products.permission.people_manage": "Personen verwalten",
        "products.permission.people_manage_planning": "Teams, Tätigkeiten und Kenntnisse bearbeiten",
        "products.permission.location_manage": "Standorte verwalten",
        "products.permission.people_invite": "Personen einladen",
        "products.permission.directory_search": "Im Verzeichnis suchen",
    },
}
