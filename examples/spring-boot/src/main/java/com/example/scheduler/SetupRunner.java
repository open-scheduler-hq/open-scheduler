package com.example.scheduler;

import java.time.Duration;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnBooleanProperty;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * Runs {@link RoomsSetup} once the app serves (the engine fetches the JWKS from it), in the background, trying again
 * every few seconds until it succeeds: the engine may start after the app. Off with {@code example.setup.enabled:
 * false} (the tests).
 */
@Component
@ConditionalOnBooleanProperty(name = "example.setup.enabled", matchIfMissing = true)
class SetupRunner {

    private static final Logger log = LoggerFactory.getLogger(SetupRunner.class);
    static final Duration RETRY = Duration.ofSeconds(3);

    private final RoomsSetup setup;

    SetupRunner(RoomsSetup setup) {
        this.setup = setup;
    }

    @EventListener(ApplicationReadyEvent.class)
    void start() {
        Thread.ofVirtual().name("rooms-setup").start(this::run);
    }

    private void run() {
        while (true) {
            try {
                String workspace = setup.runOnce();
                log.info("the Rooms workspace is ready: {}", workspace);
                return;
            } catch (RuntimeException e) {
                log.warn("the Rooms setup failed, trying again in {}s: {}", RETRY.toSeconds(), e.getMessage());
            }
            try {
                Thread.sleep(RETRY);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }
}
