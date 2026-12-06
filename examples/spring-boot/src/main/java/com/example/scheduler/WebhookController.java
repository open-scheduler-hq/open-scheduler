package com.example.scheduler;

import com.example.scheduler.RecentEvents.Event;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.io.InputStream;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The webhook receiver (M6 spec §7): the engine's {@code booking.*} events, checked with the Standard Webhooks
 * signature before the body is parsed; and {@code GET /events}, the page's list of the ones accepted.
 */
@RestController
class WebhookController {

    static final int MAX_BODY_BYTES = 1024 * 1024;
    private static final Logger log = LoggerFactory.getLogger(WebhookController.class);

    private final WebhookVerifier verifier;
    private final WebhookSecret secret;
    private final RecentEvents events;
    private final JsonMapper json = JsonMapper.builder().build();

    WebhookController(WebhookVerifier verifier, WebhookSecret secret, RecentEvents events) {
        this.verifier = verifier;
        this.secret = secret;
        this.events = events;
    }

    @PostMapping(SecurityConfig.WEBHOOK_PATH)
    ResponseEntity<Void> receive(
            HttpServletRequest request,
            @RequestHeader(name = "webhook-id", required = false) String id,
            @RequestHeader(name = "webhook-timestamp", required = false) String timestamp,
            @RequestHeader(name = "webhook-signature", required = false) String signature)
            throws IOException {
        Optional<String> known = secret.get();
        if (known.isEmpty()) {
            // The setup hasn't created or rotated the webhook yet: the engine tries again later.
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).header("Retry-After", "5").build();
        }
        byte[] body;
        try (InputStream in = request.getInputStream()) {
            body = in.readNBytes(MAX_BODY_BYTES + 1);
        }
        if (body.length > MAX_BODY_BYTES) {
            return ResponseEntity.status(HttpStatus.CONTENT_TOO_LARGE).build();
        }
        switch (verifier.check(id, timestamp, signature, body, known.get(), Instant.now())) {
            case OK -> {}
            case MISSING -> {
                return ResponseEntity.badRequest().build();
            }
            case STALE, BAD_SIGNATURE -> {
                log.warn("refused a webhook delivery ({}) whose signature or timestamp didn't check", id);
                return ResponseEntity.status(HttpStatus.UNAUTHORIZED).build();
            }
        }
        JsonNode event;
        try {
            event = json.readTree(body);
        } catch (JacksonException e) {
            return ResponseEntity.badRequest().build();
        }
        if (!event.isObject() || !event.path("type").isString()) {
            return ResponseEntity.badRequest().build();
        }
        events.add(id, new Event(
                event.path("type").asString(),
                event.path("subject_id").asString(""),
                event.path("actor").asString(""),
                event.path("occurred_at").asString("")));
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/events")
    List<Map<String, String>> recent() {
        return events.list().stream()
                .map(e -> Map.of(
                        "type", e.type(),
                        "booking_id", e.bookingId(),
                        "actor", e.actor(),
                        "occurred_at", e.occurredAt()))
                .toList();
    }
}
