"""The plugin's texts (M4 spec §9.2), English and German: the error codes' sentences, which the problem format carries
in the person's language (M9 spec §2.2)."""

from typing import Final

__all__ = ["MESSAGES"]

_EN: Final = {
    "ai.plugin.name": "AI",
    "ai.plugin.about": "Booking from a sentence, setting up a workspace from a description, and access for assistants "
    "(MCP).",
    "ai.not_configured": "AI isn't set up for this organization.",
    "ai.no_secret_key": "This server has no secret key to protect stored keys: its operator must set one first.",
    "ai.base_url_not_allowed": "This address isn't one the instance allows; ask the instance's administrator.",
    "ai.provider_missing": "The software for this provider isn't installed on the server: {install}.",
    "ai.unreachable": "The AI provider can't be reached.",
    "ai.timeout": "The AI provider took too long to answer.",
    "ai.key_refused": "The AI provider refused the key.",
    "ai.rate_limited": "The AI provider is busy or the key's limit is reached; try again later.",
    "ai.refused": "The AI declined to answer this request.",
    "ai.too_long": "The AI's answer was too long; try a shorter request.",
    "ai.bad_answer": "The AI's answer couldn't be used.",
    "ai.provider_error": "The AI provider answered with an error.",
    "ai.throttled": "Too many AI requests in a short time; try again in a few minutes.",
    "ai.ceiling": "This organization has used today's AI allowance.",
    "ai.address_refused": "This address can't be reached from the server.",
    "ai.invalid": "These AI settings can't work as they are; check the provider, the model and the address.",
    "ai.key_missing": "Using your own key needs the API key.",
    "ai.setup_failed": "The AI couldn't write a template this time; try again, or describe it differently.",
    "ai.setup_not_found": "This setup doesn't exist, or it expired.",
    "ai.setup_busy": "This organization's last setup is still running; try again once it's done.",
    "ai.booking_unclear": "The AI's answer couldn't become a booking; try saying it differently.",
    "ai.proposal_not_found": "This proposal is gone: saved, discarded or older than seven days.",
    "ai.mcp_off": (
        "Assistants (MCP) aren't on for this organization; an administrator can turn them on in the AI settings."
    ),
    "ai.mcp_bearer_only": "Assistants connect with an API token in the Authorization header, not a browser session.",
    "ai.mcp_read_only": "This token can only read: create a token that may write to propose bookings.",
    "ai.proposal_private": "Bookings of this type can't be proposed by an assistant: book it in Open Scheduler.",
    "ai.proposal_not_own": "Only the person's own bookings can be proposed for cancellation.",
    "ai.proposal_unclear": (
        "These arguments can't be a booking here ({reason}): take the ids from describe_workspace and give times as "
        "2026-12-23 or 2026-12-23T09:00."
    ),
    "ai.booking_unclear_unknown_id": (
        "The AI's answer named something you can't book here; say which type and what to book, as listed."
    ),
    "ai.booking_unclear_refused": "The AI's answer picked something that can't be booked that way; choose another.",
    "ai.booking_unclear_time": "The AI couldn't tell when; give the dates, for example 23 December to 2 January.",
    "ai.booking_unclear_repeat": (
        "The AI's repeat can't be shown in the form; say it as daily, weekly on given days, or monthly on one day."
    ),
}
_DE: Final = {
    "ai.plugin.name": "KI",
    "ai.plugin.about": "Buchen mit einem Satz, das Einrichten eines Arbeitsbereichs aus einer Beschreibung und der "
    "Zugang für Assistenten (MCP).",
    "ai.not_configured": "KI ist für diese Organisation nicht eingerichtet.",
    "ai.no_secret_key": (
        "Dieser Server hat keinen geheimen Schlüssel, um gespeicherte Schlüssel zu schützen: "
        "Der Betreiber muss zuerst einen festlegen."
    ),
    "ai.base_url_not_allowed": (
        "Diese Adresse ist auf dieser Instanz nicht erlaubt; fragen Sie die Administration der Instanz."
    ),
    "ai.provider_missing": "Die Software für diesen Anbieter ist auf dem Server nicht installiert: {install}.",
    "ai.unreachable": "Der KI-Anbieter ist nicht erreichbar.",
    "ai.timeout": "Der KI-Anbieter hat zu lange für die Antwort gebraucht.",
    "ai.key_refused": "Der KI-Anbieter hat den Schlüssel abgelehnt.",
    "ai.rate_limited": (
        "Der KI-Anbieter ist ausgelastet oder das Limit des Schlüssels ist erreicht; versuchen Sie es später erneut."
    ),
    "ai.refused": "Die KI hat diese Anfrage nicht beantwortet.",
    "ai.too_long": "Die Antwort der KI war zu lang; versuchen Sie eine kürzere Anfrage.",
    "ai.bad_answer": "Die Antwort der KI war nicht verwendbar.",
    "ai.provider_error": "Der KI-Anbieter hat mit einem Fehler geantwortet.",
    "ai.throttled": "Zu viele KI-Anfragen in kurzer Zeit; versuchen Sie es in einigen Minuten erneut.",
    "ai.ceiling": "Diese Organisation hat das heutige KI-Kontingent aufgebraucht.",
    "ai.address_refused": "Diese Adresse ist vom Server aus nicht erreichbar.",
    "ai.invalid": "Diese KI-Einstellungen funktionieren so nicht; prüfen Sie Anbieter, Modell und Adresse.",
    "ai.key_missing": "Für den eigenen Schlüssel wird der API-Schlüssel gebraucht.",
    "ai.setup_failed": (
        "Die KI konnte diesmal keine Vorlage schreiben; versuchen Sie es erneut oder beschreiben Sie es anders."
    ),
    "ai.setup_not_found": "Diese Einrichtung gibt es nicht, oder sie ist abgelaufen.",
    "ai.setup_busy": (
        "Die letzte Einrichtung dieser Organisation läuft noch; versuchen Sie es erneut, sobald sie fertig ist."
    ),
    "ai.booking_unclear": "Die KI-Antwort ergab keine Buchung; versuchen Sie es anders zu formulieren.",
    "ai.proposal_not_found": "Dieser Vorschlag ist nicht mehr da: gespeichert, verworfen oder älter als sieben Tage.",
    "ai.mcp_off": (
        "Assistenten (MCP) sind für diese Organisation nicht eingeschaltet; eine Administratorin oder ein "
        "Administrator kann sie in den KI-Einstellungen einschalten."
    ),
    "ai.mcp_bearer_only": (
        "Assistenten verbinden sich mit einem API-Token im Authorization-Header, nicht mit einer Browsersitzung."
    ),
    "ai.mcp_read_only": (
        "Dieses Token kann nur lesen: Erstellen Sie ein Token mit Schreibrecht, um Buchungen vorzuschlagen."
    ),
    "ai.proposal_private": (
        "Buchungen dieser Art kann ein Assistent nicht vorschlagen: Buchen Sie sie in Open Scheduler."
    ),
    "ai.proposal_not_own": "Nur eigene Buchungen können zur Stornierung vorgeschlagen werden.",
    "ai.proposal_unclear": (
        "Diese Angaben ergeben hier keine Buchung ({reason}): Nehmen Sie die IDs aus describe_workspace und geben Sie "
        "Zeiten als 2026-12-23 oder 2026-12-23T09:00 an."
    ),
    "ai.booking_unclear_unknown_id": (
        "Die KI-Antwort nannte etwas, das Sie hier nicht buchen können; nennen Sie Art und Gegenstand wie aufgeführt."
    ),
    "ai.booking_unclear_refused": (
        "Die KI-Antwort wählte etwas, das so nicht gebucht werden kann; wählen Sie etwas anderes."
    ),
    "ai.booking_unclear_time": (
        "Die KI konnte nicht erkennen, wann; nennen Sie die Daten, zum Beispiel 23. Dezember bis 2. Januar."
    ),
    "ai.booking_unclear_repeat": (
        "Die Wiederholung der KI passt nicht ins Formular; sagen Sie täglich, wöchentlich an Tagen "
        "oder monatlich an einem Tag."
    ),
}

MESSAGES: Final[dict[str, dict[str, str]]] = {"en": _EN, "de": _DE}
