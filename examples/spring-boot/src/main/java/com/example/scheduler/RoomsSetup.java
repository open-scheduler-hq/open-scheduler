package com.example.scheduler;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;
import org.springframework.stereotype.Component;
import org.springframework.web.client.ResourceAccessException;
import tools.jackson.databind.JsonNode;

/**
 * Sets up the example's workspace through the engine's REST API, as any backend would (decisions 5 and 6): the "Rooms"
 * workspace, a Room resource type, Room 1–3 in the workspace's tree, a Meeting booking type whose bookings wait for
 * approval, and a webhook for {@code booking.*} events to the app. Each thing is found by its {@code external_id}
 * ({@code spring-example:…}) before it is made, so a restart, or a setup cut off half way, makes nothing twice. The
 * webhook's secret is shown only when the webhook is made or its secret rotated, and the app keeps it in memory only,
 * so every run rotates it.
 */
@Component
public class RoomsSetup {

    static final String PREFIX = "spring-example:";
    static final int ROOMS = 3;
    static final String EVENTS = "booking.*";
    static final String UNREACHABLE = "the engine can't be reached";

    /** Where the setup is: the workspace once known, and whether everything is in place. */
    public record State(String workspaceId, boolean ready, String problem) {}

    private final EngineClient engine;
    private final ExampleProperties properties;
    private final WebhookSecret secret;
    private final AtomicReference<State> state = new AtomicReference<>(new State(null, false, "starting"));

    public RoomsSetup(EngineClient engine, ExampleProperties properties, WebhookSecret secret) {
        this.engine = engine;
        this.properties = properties;
        this.secret = secret;
    }

    public State state() {
        return state.get();
    }

    /** One attempt; returns the workspace's id. On failure the state names the problem, and the caller tries again. */
    public String runOnce() {
        try {
            String workspace = ensure("/workspaces", "rooms", Map.of(), Map.of("name", "Rooms"));
            state.set(new State(workspace, false, "setting up"));
            String roomType =
                    ensure("/resource-types", "room-type", Map.of(), Map.of("name", "Room", "default_capacity", 1));
            List<String> rooms = new ArrayList<>();
            for (int i = 1; i <= ROOMS; i++) {
                rooms.add(ensure(
                        "/resources",
                        "room-" + i,
                        Map.of(),
                        Map.of("resource_type_id", roomType, "name", "Room " + i)));
            }
            ensure(
                    "/booking-types",
                    "meeting",
                    Map.of("workspace_id", workspace),
                    Map.of("workspace_id", workspace, "name", "Meeting", "approval", "required"));
            placeInTree(workspace, rooms);
            secret.set(webhookSecret());
            state.set(new State(workspace, true, null));
            return workspace;
        } catch (RuntimeException e) {
            // The page shows the problem to signed-in users: an unreachable engine's message names its internal URL
            // (and often ends in ": null"), so it stays in the log (SetupRunner) only.
            String problem = e instanceof ResourceAccessException ? UNREACHABLE : e.getMessage();
            State before = state.get();
            state.set(new State(before.workspaceId(), false, problem));
            throw e;
        }
    }

    /** The id of the thing whose {@code external_id} is {@code spring-example:<key>}, made from {@code fields}. */
    private String ensure(String path, String key, Map<String, String> scope, Map<String, ?> fields) {
        String externalId = PREFIX + key;
        return found(path, externalId, scope).map(item -> item.path("id").asString()).orElseGet(() -> {
            Map<String, Object> body = new LinkedHashMap<>(fields);
            body.put("external_id", externalId);
            return engine.post(path, body).path("id").asString();
        });
    }

    private Optional<JsonNode> found(String path, String externalId, Map<String, String> scope) {
        Map<String, String> query = new LinkedHashMap<>(scope);
        query.put("external_id", externalId);
        JsonNode items = engine.get(path, query).path("items");
        return items.isEmpty() ? Optional.empty() : Optional.of(items.get(0));
    }

    /** Adds a tree node for each room the workspace's tree doesn't hold yet. */
    private void placeInTree(String workspace, List<String> rooms) {
        String path = "/workspaces/" + workspace + "/nodes";
        Set<String> placed = new HashSet<>();
        for (JsonNode node : engine.get(path, Map.of())) {
            if (node.path("resource_id").isString()) {
                placed.add(node.path("resource_id").asString());
            }
        }
        for (String room : rooms) {
            if (!placed.contains(room)) {
                engine.post(path, Map.of("resource_id", room));
            }
        }
    }

    /** Makes the webhook, or points the existing one at this app and rotates its secret; returns the secret. */
    private String webhookSecret() {
        String url = properties.webhookUrl().toString();
        String externalId = PREFIX + "webhook";
        Optional<JsonNode> existing = found("/webhooks", externalId, Map.of());
        if (existing.isEmpty()) {
            Map<String, ?> body = Map.of("url", url, "events", List.of(EVENTS), "external_id", externalId);
            return engine.post("/webhooks", body).path("secret").asString();
        }
        JsonNode hook = existing.get();
        String id = hook.path("id").asString();
        // Someone may have pointed it elsewhere, turned it off or narrowed its events: the example needs all three.
        boolean ours = url.equals(hook.path("url").asString())
                && hook.path("active").asBoolean(false)
                && hook.path("events").size() == 1
                && EVENTS.equals(hook.path("events").path(0).asString());
        if (!ours) {
            engine.patch("/webhooks/" + id, Map.of("url", url, "events", List.of(EVENTS), "active", true));
        }
        return engine.post("/webhooks/" + id + "/rotate-secret", null).path("secret").asString();
    }
}
