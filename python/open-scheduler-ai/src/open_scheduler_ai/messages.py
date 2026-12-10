"""The plugin's texts (M4 spec §9.2), English and German: the error codes' sentences, which the problem format carries
in the person's language (M9 spec §2.2)."""

from typing import Final

__all__ = ["MESSAGES"]

_EN: Final = {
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
}
_DE: Final = {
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
}

MESSAGES: Final[dict[str, dict[str, str]]] = {"en": _EN, "de": _DE}
