package com.example.scheduler;

import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import org.springframework.stereotype.Component;

/**
 * The webhook's secret, which the engine gives when the setup creates the webhook or rotates its secret (decision 6).
 * Kept in memory only: a restart rotates it again, so the app stores no secret.
 */
@Component
public class WebhookSecret {

    private final AtomicReference<String> secret = new AtomicReference<>();

    public void set(String value) {
        secret.set(value);
    }

    public Optional<String> get() {
        return Optional.ofNullable(secret.get());
    }

    void clear() {
        secret.set(null);
    }
}
