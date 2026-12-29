"""Booking links (M10 spec §6.5): people without an account book an item, or one of a category's, through a link an
Equipment admin made.

- `codes`: the links' and the visitors' codes and the addresses they stand in, made in one place.
- `links`: the admin's side: making, limiting and ending links.
- `shown`: what a link shows whoever opens it.
- `visits`: asking, confirming, cancelling and forgetting; whom a booking is for.
- `emails`: what a visitor hears by email, and `cleaning`: what goes with time.

**A public route has no user, and works as the plugin, for whom every permission check passes.** So `visits` alone books
for a visitor: it sets the booking's status itself, never overrides a rule, and answers with nothing of the engine's but
the codes of its rules (`shown.plain_issue`)."""
