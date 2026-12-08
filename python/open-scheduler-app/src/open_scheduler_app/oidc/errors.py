"""Why a sign-in with a provider stopped (part E plan, decision 18): the public `code` the sign-in screen shows, the
precise `reason`, which is logged and never shown, and the provider's own error code when it sent one. Neither holds
a token, a code or a secret."""

__all__ = ["OidcRefused", "OidcUnavailable"]


class OidcRefused(Exception):
    """`keep_login`: the login cookie names another login, still running, which this refusal leaves alone."""

    def __init__(self, code: str, reason: str, *, provider_error: str | None = None, keep_login: bool = False) -> None:
        super().__init__(f"{code}: {reason}")
        self.code = code
        self.reason = reason
        self.provider_error = provider_error
        self.keep_login = keep_login


class OidcUnavailable(OidcRefused):
    """The provider can't be used now: its discovery document, keys or token endpoint can't be reached or read, or
    name endpoints the app won't use."""

    def __init__(self, reason: str) -> None:
        OidcRefused.__init__(self, "oidc.unavailable", reason)
